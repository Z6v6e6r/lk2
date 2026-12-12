import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';

import type { GiftCertificateBankTestProvider } from '@phub/api-sdk';

import type {
  CreateGiftCertificateOrderRequest,
  GiftCertificateOrder,
  GiftCertificateOrderCommandResult,
  GiftCertificatePaymentIntent,
  PublicGiftCertificateCatalog,
} from './auth-gateway.js';
import giftCardStackUrl from './assets/gift-certificates/gift-card-stack.webp';
import glassHeartUrl from './assets/gift-certificates/glass-heart.webp';
import heartCoinFlatUrl from './assets/gift-certificates/heart-coin-flat.webp';
import heartCoinSideUrl from './assets/gift-certificates/heart-coin-side.webp';
import { GiftCardNominalStep, GiftPopupNominalStep } from './GiftCardNominalStep.js';

export interface GiftCertificateSaleGateway {
  readonly recordOpening?: ((designId: string, openingId: string) => Promise<void>) | undefined;
  readonly getCatalog: () => Promise<PublicGiftCertificateCatalog>;
  readonly createOrder: (
    input: CreateGiftCertificateOrderRequest,
    analyticsOpeningId?: string,
  ) => Promise<GiftCertificateOrderCommandResult>;
  readonly createPayment: (
    orderId: string,
    provider?: GiftCertificateBankTestProvider,
  ) => Promise<GiftCertificatePaymentIntent>;
  readonly getBankTestProviders?: () => Promise<readonly GiftCertificateBankTestProvider[]>;
  readonly reconcileBankTest?: (orderId: string) => Promise<void>;
  readonly getOrder: (orderId: string) => Promise<GiftCertificateOrder>;
  readonly downloadCertificate: (orderId: string) => Promise<Blob>;
}

const testBankLabels: Record<GiftCertificateBankTestProvider, string> = {
  TBANK_TEST: 'Т-Банк · тест',
  ALFA_TEST: 'Альфа-Банк · тест',
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestedOrderId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const value = new URL(window.location.href).searchParams.get('orderId');
  return value && UUID_PATTERN.test(value) ? value : undefined;
}

function rubles(amountMinor: number): string {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    maximumFractionDigits: 0,
  }).format(amountMinor / 100);
}

function artworkRubles(amountMinor: number): string {
  return `${new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100)}₽`;
}

function scrollToStep(id: string): void {
  const target = document.getElementById(id);
  if (!target) return;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    switch ((error as { readonly code?: unknown }).code) {
      case 'GIFT_CATALOG_VERSION_STALE':
      case 'GIFT_DESIGN_UNAVAILABLE':
      case 'GIFT_DENOMINATION_UNAVAILABLE':
        return 'Витрина обновилась. Перезагрузите страницу и выберите вариант ещё раз.';
      case 'GIFT_PAYMENT_SANDBOX_DISABLED':
        return 'Тестовая оплата сейчас выключена.';
      case 'GIFT_BANK_TEST_REGISTRATION_PENDING':
        return 'Регистрация платежа пока не подтверждена. Повторный заказ создавать не нужно.';
      case 'GIFT_BANK_TEST_UNAVAILABLE':
        return 'Тестовый эквайринг сейчас недоступен.';
      case 'PREVIEW_EMAIL_REQUIRED':
        return 'Введите тестовые адреса в домене example.test.';
      default:
        break;
    }
  }
  return 'Не удалось подготовить заказ. Проверьте данные и повторите.';
}

function GiftCheckoutDialog(props: { readonly children: React.ReactNode }): React.JSX.Element {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);

  function openCheckout(): void {
    dialog.current?.showModal?.();
  }

  useEffect(() => {
    openCheckout();
  }, []);

  return (
    <>
      <button type="button" className="gift-sale-open-checkout" onClick={openCheckout}>
        Открыть оформление
      </button>
      <dialog ref={dialog} className="gift-sale-dialog" aria-labelledby={titleId}>
        <header className="gift-sale-dialog-header">
          <h1 id={titleId}>Подарочный сертификат</h1>
          <button
            type="button"
            aria-label="Закрыть оформление"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </header>
        {props.children}
      </dialog>
    </>
  );
}

export function GiftCertificatesPage(props: {
  readonly gateway: GiftCertificateSaleGateway;
  readonly surface: 'public' | 'user';
  readonly standalone?: boolean;
}): React.JSX.Element {
  const returnOrderId = requestedOrderId();
  const query = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search);
  const popup =
    props.surface === 'public' &&
    !returnOrderId &&
    (props.standalone || query?.get('popup') === '1');
  const requestedDesignKey = popup ? query?.get('design') : null;
  const { getCatalog, getOrder, getBankTestProviders, reconcileBankTest, recordOpening } =
    props.gateway;
  const openings = useRef(new Map<string, string>());
  const bankReturn = query?.get('bankTest') === '1';
  const [banks, setBanks] = useState<readonly GiftCertificateBankTestProvider[]>([]);
  const [bank, setBank] = useState<GiftCertificateBankTestProvider>();
  const [catalog, setCatalog] = useState<PublicGiftCertificateCatalog | null>(null);
  const [audience, setAudience] = useState<'FOR_HER' | 'FOR_HIM'>('FOR_HER');
  const [designId, setDesignId] = useState('');
  const [denominationId, setDenominationId] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [message, setMessage] = useState('');
  const [deliveryMode, setDeliveryMode] = useState<'IMMEDIATE' | 'SCHEDULED'>('IMMEDIATE');
  const [scheduledFor, setScheduledFor] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [payment, setPayment] = useState<GiftCertificatePaymentIntent | null>(null);
  const [order, setOrder] = useState<GiftCertificateOrderCommandResult | null>(null);
  const [recoveredOrder, setRecoveredOrder] = useState<GiftCertificateOrder | null>(null);
  const [orderCheckExpired, setOrderCheckExpired] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (returnOrderId) return;
    let active = true;
    void getCatalog().then(
      (loaded) => {
        if (!active) return;
        const design = requestedDesignKey
          ? loaded.designs.find((candidate) => candidate.key === requestedDesignKey)
          : loaded.designs[0];
        if (!design) {
          setError('Этот дизайн больше недоступен. Выберите другой дизайн в витрине.');
          setLoading(false);
          return;
        }
        setCatalog(loaded);
        setDesignId(design.id);
        if (design.audience === 'FOR_HIM') setAudience('FOR_HIM');
        const preset = popup
          ? loaded.denominations.find(({ amountMinor }) => amountMinor === 500_000)
          : undefined;
        setDenominationId((preset ?? loaded.denominations[0])?.id ?? '');
        setLoading(false);
      },
      () => {
        if (!active) return;
        setError('Витрина сертификатов пока недоступна.');
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [getCatalog, popup, requestedDesignKey, returnOrderId]);

  useEffect(() => {
    if (!getBankTestProviders || returnOrderId) return;
    let active = true;
    void getBankTestProviders()
      .then((providers) => {
        if (active) setBanks(providers);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [getBankTestProviders, returnOrderId]);

  useEffect(() => {
    if (!returnOrderId) return;
    const orderId = returnOrderId;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const reconcile = bankReturn;
    const poll = async (): Promise<void> => {
      attempts += 1;
      try {
        if (reconcile && (attempts === 1 || attempts % 5 === 0)) {
          await reconcileBankTest?.(orderId).catch(() => undefined);
        }
        const current = await getOrder(orderId);
        if (!active) return;
        setRecoveredOrder(current);
        setError(null);
        if (current.status === 'PAYMENT_FAILED' || current.status === 'CANCELLED') return;
        if (
          reconcile &&
          current.status === 'PAID' &&
          current.fulfillment?.certificate.downloadReady
        ) {
          // A test cash register normally acknowledges before it returns the fiscal stamp.
          if (attempts < 60) timer = setTimeout(() => void poll(), 2_000);
        } else if (!current.fulfillment?.certificate.downloadReady) {
          if (attempts < 60) {
            timer = setTimeout(() => void poll(), 1_000);
          } else {
            setOrderCheckExpired(true);
          }
        }
      } catch {
        if (!active) return;
        if (attempts < 5) {
          timer = setTimeout(() => void poll(), 1_000);
        } else {
          setError('Не удалось открыть заказ. Проверьте ссылку или обновите страницу.');
        }
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [bankReturn, getOrder, reconcileBankTest, returnOrderId]);

  async function downloadIssuedCertificate(): Promise<void> {
    if (!recoveredOrder?.fulfillment?.certificate.downloadReady) return;
    setDownloadBusy(true);
    setError(null);
    try {
      const blob = await props.gateway.downloadCertificate(recoveredOrder.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${recoveredOrder.fulfillment.certificate.certificateNumber}.pdf`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setError('Сертификат готов, но скачивание временно недоступно. Повторите ещё раз.');
    } finally {
      setDownloadBusy(false);
    }
  }

  const selectedDesign = useMemo(
    () => catalog?.designs.find((design) => design.id === designId),
    [catalog, designId],
  );
  useEffect(() => {
    if (returnOrderId || !selectedDesign || !recordOpening || !globalThis.crypto?.randomUUID)
      return;
    if (openings.current.has(selectedDesign.id)) return;
    const openingId = globalThis.crypto.randomUUID();
    openings.current.set(selectedDesign.id, openingId);
    // Telemetry is best effort. It must not delay checkout or be retried by a React remount.
    void recordOpening(selectedDesign.id, openingId).catch(() => undefined);
  }, [recordOpening, returnOrderId, selectedDesign]);

  const selectedDenomination = useMemo(
    () => catalog?.denominations.find((item) => item.id === denominationId),
    [catalog, denominationId],
  );
  const visibleDesigns = useMemo(
    () =>
      catalog?.designs.filter(
        (design) => design.audience === audience || design.audience === 'UNIVERSAL',
      ) ?? [],
    [audience, catalog],
  );

  function selectAudience(nextAudience: 'FOR_HER' | 'FOR_HIM'): void {
    setAudience(nextAudience);
    const nextDesigns =
      catalog?.designs.filter(
        (design) => design.audience === nextAudience || design.audience === 'UNIVERSAL',
      ) ?? [];
    if (!nextDesigns.some((design) => design.id === designId)) {
      setDesignId(nextDesigns[0]?.id ?? catalog?.designs[0]?.id ?? '');
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!catalog || !designId || !denominationId || !termsAccepted) return;
    setBusy(true);
    setError(null);
    try {
      const created =
        order ??
        (await props.gateway.createOrder(
          {
            catalogId: catalog.id,
            designId,
            denominationId,
            buyerEmail,
            recipientName,
            recipientEmail,
            message: message.trim() || null,
            deliveryMode,
            scheduledFor:
              deliveryMode === 'SCHEDULED' && scheduledFor
                ? new Date(scheduledFor).toISOString()
                : null,
            termsAccepted: true,
          },
          openings.current.get(designId),
        ));
      setOrder(created);
      setPayment(await props.gateway.createPayment(created.id, bank));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (returnOrderId) {
    const paymentEnded =
      recoveredOrder?.status === 'PAYMENT_FAILED' || recoveredOrder?.status === 'CANCELLED';
    return (
      <main className="gift-sale-shell gift-sale-state">
        <h1>Ваш сертификат</h1>
        {recoveredOrder ? (
          <section className="gift-sale-ready gift-sale-fulfillment" role="status">
            <div>
              <small>Заказ {recoveredOrder.orderNumber}</small>
              <strong>
                {recoveredOrder.fulfillment?.certificate.downloadReady
                  ? `Сертификат ${recoveredOrder.fulfillment.certificate.certificateNumber} готов`
                  : recoveredOrder.status === 'PAID'
                    ? 'Оплата подтверждена — выпускаем сертификат'
                    : recoveredOrder.status === 'PAYMENT_FAILED'
                      ? 'Оплата отклонена'
                      : recoveredOrder.status === 'CANCELLED'
                        ? 'Оплата отменена'
                        : 'Ожидаем подтверждение оплаты'}
              </strong>
              {recoveredOrder.fulfillment?.delivery ? (
                <span>
                  Доставка:{' '}
                  {recoveredOrder.fulfillment.delivery.status === 'SANDBOXED'
                    ? 'проверена в sandbox, письмо наружу не отправлялось'
                    : recoveredOrder.fulfillment.delivery.status === 'DELIVERED'
                      ? 'отправлено'
                      : recoveredOrder.fulfillment.delivery.status === 'FAILED'
                        ? 'нужна повторная отправка'
                        : 'в очереди'}
                </span>
              ) : null}
            </div>
            {recoveredOrder.fulfillment?.certificate.downloadReady ? (
              <button
                type="button"
                disabled={downloadBusy}
                onClick={() => void downloadIssuedCertificate()}
              >
                {downloadBusy ? 'Готовим файл…' : 'Скачать PDF'}
              </button>
            ) : paymentEnded ? (
              <a href={props.standalone ? './' : props.surface === 'user' ? '/' : '/giftcard'}>
                Оформить новый заказ
              </a>
            ) : orderCheckExpired || error ? (
              <a href={`?orderId=${returnOrderId}${bankReturn ? '&bankTest=1' : ''}`}>
                Обновить статус
              </a>
            ) : (
              <span className="loader" aria-hidden="true" />
            )}
          </section>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        {!recoveredOrder && !error ? <p role="status">Проверяем статус заказа…</p> : null}
      </main>
    );
  }

  if (loading) {
    return (
      <main className="gift-sale-shell gift-sale-state" aria-busy="true">
        <span className="loader" aria-hidden="true" />
        <h1>Загружаем сертификаты</h1>
      </main>
    );
  }
  if (!catalog) {
    return (
      <main className="gift-sale-shell gift-sale-state">
        <h1>Сертификаты недоступны</h1>
        <p role="alert">{error}</p>
        <a href={props.standalone ? './' : props.surface === 'user' ? '/' : '/giftcard'}>
          Вернуться
        </a>
      </main>
    );
  }

  const Checkout = popup ? GiftCheckoutDialog : Fragment;
  const CheckoutBody = popup ? 'div' : Fragment;
  const amountMinor = selectedDenomination?.amountMinor;
  const cardAmount = amountMinor === undefined ? '—' : artworkRubles(amountMinor);
  const paymentAction =
    payment && order ? (
      <section className="gift-sale-ready" role="status">
        <div>
          <small>Заказ {order.orderNumber}</small>
          <strong>Сумма подтверждена сервером: {rubles(order.amountMinor)}</strong>
        </div>
        <a href={payment.nextAction.url}>Перейти к тестовой оплате</a>
      </section>
    ) : (
      <button type="submit" disabled={busy || !termsAccepted || !denominationId}>
        {busy
          ? 'Готовим оплату…'
          : order
            ? 'Проверить ссылку на оплату'
            : popup
              ? 'Перейти к оплате'
              : 'Оформить тестовый заказ'}
      </button>
    );
  return (
    <main className="gift-sale-shell" data-popup={popup}>
      {popup ? null : props.surface === 'user' ? (
        <section className="gift-sale-mobile-intro">
          <header className="gift-sale-mobile-header">
            <a className="gift-sale-mobile-back" href="/" aria-label="Вернуться на Главную">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M15 5 8 12l7 7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </a>
            <h1>Подарочная карта</h1>
            <span className="gift-sale-mobile-header-spacer" aria-hidden="true" />
          </header>

          <section className="gift-sale-mobile-hero" aria-labelledby="gift-sale-mobile-description">
            <div className="gift-sale-mobile-visual">
              <img
                className="gift-sale-mobile-decor gift-sale-mobile-heart-top"
                src={glassHeartUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
              <img
                className="gift-sale-mobile-decor gift-sale-mobile-coin-top"
                src={heartCoinFlatUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
              <img
                className="gift-sale-mobile-decor gift-sale-mobile-coin-side"
                src={heartCoinSideUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
              <img
                className="gift-sale-mobile-decor gift-sale-mobile-heart-bottom"
                src={glassHeartUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
              <span className="gift-sale-mobile-plus" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path
                    d="M9 4v10M4 9h10"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <img
                className="gift-sale-mobile-cards"
                src={giftCardStackUrl}
                alt="Пример двух подарочных карт ПадлхАБ"
                draggable={false}
                fetchPriority="high"
              />
            </div>

            <div className="gift-sale-mobile-content">
              <p id="gift-sale-mobile-description">
                Собери в конструкторе дизайн подарочной карты и порадуй своих близких
              </p>
              <button type="button" onClick={() => scrollToStep('gift-design-builder')}>
                Перейти к дизайну
              </button>
              <span className="gift-sale-mobile-chevron" aria-hidden="true">
                <svg width="32" height="18" viewBox="0 0 32 18" fill="none">
                  <path
                    d="M2 2l14 13L30 2"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
          </section>
        </section>
      ) : (
        <>
          <nav className="gift-sale-nav" aria-label="Навигация витрины сертификатов">
            <a href="https://padlhub.ru/" aria-label="Вернуться">
              <span aria-hidden="true">←</span>
            </a>
            <span className="gift-sale-nav-mark" aria-hidden="true">
              PH
            </span>
            <a href="/gift-certificates">Начать играть</a>
          </nav>

          <header className="gift-sale-header">
            <h1>
              Идеальный подарок <span className="gift-sale-title-gradient">без хлопот</span>
            </h1>
          </header>

          <section className="gift-sale-hero" aria-labelledby="gift-sale-hero-copy">
            <div className="gift-sale-hero-card" aria-hidden="true">
              {selectedDesign ? <img src={selectedDesign.imageUrl} alt="" /> : null}
            </div>
            <div className="gift-sale-hero-coin gift-sale-hero-coin--left" aria-hidden="true">
              ×
            </div>
            <div className="gift-sale-hero-coin gift-sale-hero-coin--right" aria-hidden="true">
              ×
            </div>
            <div className="gift-sale-hero-copy" id="gift-sale-hero-copy">
              <p>Соберите в конструкторе ниже дизайн подарочной карты и порадуйте своих близких</p>
              <a href="#gift-design-builder">Перейти к дизайну</a>
            </div>
          </section>
        </>
      )}

      <Checkout>
        <form
          className="gift-sale-form"
          data-v4={popup || undefined}
          onSubmit={(event) => void submit(event)}
        >
          <CheckoutBody {...(popup ? { className: 'gift-sale-popup-scroll' } : {})}>
            {popup ? (
              <>
                <section className="gift-sale-popup-preview" aria-label="Выбранный дизайн">
                  {selectedDesign ? (
                    <div className="gift-sale-popup-card">
                      <img src={selectedDesign.imageUrl} alt={selectedDesign.alt} />
                      <span
                        className="gift-sale-popup-card-amount"
                        style={{
                          left: `${Math.min(selectedDesign.amountXPercent, 84.5)}%`,
                          top: `${Math.min(selectedDesign.amountYPercent, 92.5)}%`,
                          fontSize: `${Math.min(3.2, 20 / cardAmount.length)}cqw`,
                        }}
                      >
                        {cardAmount}
                      </span>
                    </div>
                  ) : null}
                  {requestedDesignKey || catalog.designs.length === 1 ? null : (
                    <label className="gift-sale-popup-design">
                      Дизайн сертификата
                      <select
                        value={designId}
                        disabled={busy || Boolean(order)}
                        onChange={(event) => setDesignId(event.currentTarget.value)}
                      >
                        {catalog.designs.map((design) => (
                          <option key={design.id} value={design.id}>
                            {design.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </section>
                <GiftPopupNominalStep
                  denominations={catalog.denominations}
                  value={denominationId || null}
                  onChange={setDenominationId}
                  disabled={busy || Boolean(order)}
                />
              </>
            ) : (
              <section
                className="gift-sale-builder"
                id="gift-design-builder"
                data-design-preselected={Boolean(requestedDesignKey)}
              >
                <header className="gift-sale-builder-header">
                  <small>■ BL–02</small>
                  <h2>Собери карту в 3 шага</h2>
                  <span aria-hidden="true">＋</span>
                </header>

                <div className="gift-sale-audience-row">
                  <span className="gift-sale-step-pill">01&nbsp;&nbsp;|&nbsp;&nbsp;Для кого</span>
                  <div
                    className="gift-sale-audience-tabs"
                    role="group"
                    aria-label="Для кого сертификат"
                  >
                    <button
                      type="button"
                      className={audience === 'FOR_HER' ? 'is-selected' : ''}
                      onClick={() => selectAudience('FOR_HER')}
                    >
                      Для неё
                    </button>
                    <button
                      type="button"
                      className={audience === 'FOR_HIM' ? 'is-selected' : ''}
                      onClick={() => selectAudience('FOR_HIM')}
                    >
                      Для него
                    </button>
                  </div>
                </div>

                <div className="gift-sale-design-stage">
                  {selectedDesign ? (
                    <img src={selectedDesign.imageUrl} alt={selectedDesign.alt} />
                  ) : null}
                </div>

                <footer className="gift-sale-builder-footer">
                  <div className="gift-sale-design-picker" id="gift-design-step">
                    <span className="gift-sale-step-pill">02&nbsp;&nbsp;|&nbsp;&nbsp;Дизайн</span>
                    <div className="gift-sale-designs">
                      {visibleDesigns.map((design) => (
                        <label
                          className={design.id === designId ? 'is-selected' : ''}
                          key={design.id}
                        >
                          <input
                            type="radio"
                            name="design"
                            value={design.id}
                            checked={design.id === designId}
                            onChange={() => setDesignId(design.id)}
                          />
                          <img src={design.imageUrl} alt={design.alt} />
                          <span className="sr-only">{design.title}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="gift-sale-denomination-picker">
                    <span className="gift-sale-step-pill">03&nbsp;&nbsp;|&nbsp;&nbsp;Номинал</span>
                    <div className="gift-sale-denominations">
                      {catalog.denominations.map((denomination) => (
                        <label
                          className={denomination.id === denominationId ? 'is-selected' : ''}
                          key={denomination.id}
                        >
                          <input
                            type="radio"
                            name="denomination"
                            value={denomination.id}
                            checked={denomination.id === denominationId}
                            onChange={() => setDenominationId(denomination.id)}
                          />
                          <strong>{rubles(denomination.amountMinor)}</strong>
                        </label>
                      ))}
                    </div>
                  </div>
                  <GiftCardNominalStep
                    denominations={catalog.denominations}
                    value={denominationId || null}
                    onChange={setDenominationId}
                  />
                </footer>
              </section>
            )}

            <section className="gift-sale-section gift-sale-checkout" id="gift-checkout-step">
              <div className="gift-sale-section-title">
                <span>04</span>
                <div>
                  <small>Финальный шаг</small>
                  <h2>Оформление карты</h2>
                  <p>Укажите получателя — адреса защищены и не попадают в события или логи.</p>
                </div>
              </div>
              <div className="gift-sale-fields">
                <label>
                  Ваша почта
                  <input
                    type="email"
                    required
                    value={buyerEmail}
                    onChange={(event) => setBuyerEmail(event.target.value)}
                    placeholder="buyer@example.ru"
                  />
                </label>
                <label>
                  Имя получателя
                  <input
                    required
                    maxLength={120}
                    value={recipientName}
                    onChange={(event) => setRecipientName(event.target.value)}
                  />
                </label>
                <label>
                  Почта получателя
                  <input
                    type="email"
                    required
                    value={recipientEmail}
                    onChange={(event) => setRecipientEmail(event.target.value)}
                    placeholder="recipient@example.ru"
                  />
                </label>
                {catalog.flowSteps.includes('MESSAGE') ? (
                  <label className="gift-sale-wide">
                    Поздравление
                    <textarea
                      maxLength={500}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                    />
                  </label>
                ) : null}
                {catalog.flowSteps.includes('DELIVERY') &&
                catalog.policy.scheduledDeliveryEnabled ? (
                  <>
                    <label>
                      Доставка
                      <select
                        value={deliveryMode}
                        onChange={(event) => {
                          const next = event.target.value as 'IMMEDIATE' | 'SCHEDULED';
                          setDeliveryMode(next);
                          if (next === 'IMMEDIATE') setScheduledFor('');
                        }}
                      >
                        <option value="IMMEDIATE">Сразу после выпуска</option>
                        <option value="SCHEDULED">В выбранное время</option>
                      </select>
                    </label>
                    {deliveryMode === 'SCHEDULED' ? (
                      <label>
                        Дата и время
                        <input
                          type="datetime-local"
                          required
                          value={scheduledFor}
                          onChange={(event) => setScheduledFor(event.target.value)}
                        />
                      </label>
                    ) : null}
                  </>
                ) : null}
              </div>
            </section>

            {popup ? null : (
              <aside className="gift-sale-summary" aria-label="Ваш выбор">
                {selectedDesign ? (
                  <div className="gift-sale-summary-card">
                    <img
                      src={selectedDesign.imageUrl}
                      alt={`${selectedDesign.alt}. Номинал ${
                        selectedDenomination
                          ? rubles(selectedDenomination.amountMinor)
                          : 'не выбран'
                      }`}
                    />
                    <strong className="gift-sale-summary-card-amount" aria-hidden="true">
                      {selectedDenomination ? rubles(selectedDenomination.amountMinor) : '—'}
                    </strong>
                  </div>
                ) : null}
                <div className="gift-sale-summary-copy">
                  <small>Ваш выбор</small>
                  <strong>{selectedDesign?.title ?? 'Дизайн'}</strong>
                </div>
                <strong className="gift-sale-summary-amount">
                  {selectedDenomination ? rubles(selectedDenomination.amountMinor) : '—'}
                </strong>
              </aside>
            )}
            {banks.length > 0 ? (
              <div className="gift-sale-fields">
                <label>
                  Способ тестовой оплаты
                  <select
                    disabled={busy || Boolean(order)}
                    value={bank ?? ''}
                    onChange={(event) => {
                      const selected = banks.find((provider) => provider === event.target.value);
                      setBank(selected);
                    }}
                  >
                    <option value="">Симулятор PadlHub</option>
                    {banks.map((provider) => (
                      <option value={provider} key={provider}>
                        {testBankLabels[provider]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
            <label className="gift-sale-terms">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(event) => setTermsAccepted(event.target.checked)}
              />
              <span>Принимаю условия тестового оформления и обработку данных заказа.</span>
            </label>
            {error ? (
              <p className="gift-sale-error" role="alert">
                {error}
              </p>
            ) : null}
            {popup ? null : paymentAction}
            <p className="gift-sale-sandbox-note">
              {bank
                ? 'На странице банка используйте только тестовую карту. '
                : 'Используется симулятор оплаты. '}
              После подтверждения появится PDF. Письмо в тестовом контуре не отправляется.
            </p>
          </CheckoutBody>
          {popup ? (
            <footer className="gift-sale-popup-footer">
              <div className="gift-sale-popup-total" aria-live="polite">
                <small>К оплате</small>
                <strong>{amountMinor === undefined ? '—' : rubles(amountMinor)}</strong>
              </div>
              {paymentAction}
            </footer>
          ) : null}
        </form>
      </Checkout>
    </main>
  );
}
