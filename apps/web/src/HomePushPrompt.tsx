import { useEffect, useId, useRef, useState } from 'react';

import type { AppProps } from './App.js';
import type { AuthGateway, WebPushConfiguration } from './auth-gateway.js';
import {
  enableWebPush,
  getWebPushBrowserState,
  type WebPushBrowserState,
} from './web-push-client.js';
import styles from './HomePushPrompt.module.css';

interface HomePushPromptProps {
  readonly scope: string;
  readonly gateway: AuthGateway;
  readonly clientPlatform: 'web' | 'android';
  readonly devicePush?: AppProps['devicePush'];
}

/** Home-only invitation. Reading state never requests permission or registers an endpoint. */
export function HomePushPrompt({
  scope,
  gateway,
  clientPlatform,
  devicePush,
}: HomePushPromptProps) {
  const [configuration, setConfiguration] = useState<WebPushConfiguration | null>(null);
  const [browserState, setBrowserState] = useState<WebPushBrowserState>('unsupported');
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabling = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const serviceWorkerUrl =
    window.__PHUB_BOOTSTRAP__?.serviceWorkerUrl ?? '/phub-notification-sw.js';

  useEffect(() => {
    if (clientPlatform === 'android') return;
    let active = true;
    const check = () => {
      if (enabling.current || document.visibilityState === 'hidden') return;
      const configuration = gateway.getWebPushConfiguration();
      void Promise.all([
        configuration,
        configuration.then((config) =>
          getWebPushBrowserState(serviceWorkerUrl, scope, config.publicKey),
        ),
      ]).then(
        ([config, state]) => {
          if (!active || enabling.current) return;
          setConfiguration(config);
          setBrowserState(state);
        },
        () => {
          // An unavailable check is not evidence that notifications are disabled.
        },
      );
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [gateway, clientPlatform, serviceWorkerUrl, scope]);

  const state = clientPlatform === 'android' ? devicePush?.state : browserState;
  const available =
    clientPlatform === 'android'
      ? devicePush?.enabled === true
      : configuration?.enabled === true && Boolean(configuration.publicKey);
  const pending = busy || Boolean(devicePush?.busy);
  const visible =
    !dismissed &&
    available &&
    state !== undefined &&
    state !== 'unsupported' &&
    state !== 'subscribed';

  useEffect(() => {
    if (!visible) return;
    const element = dialog.current;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element?.showModal();
    return () => {
      element?.close();
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [visible]);

  function enable() {
    if (pending || enabling.current) return;
    if (clientPlatform === 'android') {
      devicePush?.enable();
      return;
    }
    if (!configuration?.enabled || !configuration.publicKey) return;
    enabling.current = true;
    setBusy(true);
    setError(null);
    // Called directly from the click so the browser retains the user's activation.
    void enableWebPush({ scope, gateway, publicKey: configuration.publicKey, serviceWorkerUrl })
      .then(
        () => setBrowserState('subscribed'),
        () => {
          if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
            setBrowserState('denied');
          }
          setError('Не удалось включить уведомления. Проверьте разрешение и попробуйте снова.');
        },
      )
      .finally(() => {
        enabling.current = false;
        setBusy(false);
      });
  }

  if (!visible) return null;
  const canEnable = state === 'default' || state === 'ready';
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={() => setDismissed(true)}
    >
      <div className={styles.content} aria-busy={pending}>
        <span className={styles.icon} aria-hidden="true">
          <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path
              d="M19 11a5.5 5.5 0 0 0-11 0c0 5-2.5 6-2.5 8h16C21.5 17 19 16 19 11ZM12 23h3M21 4l1-2M24 7l2-1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <h2 id={titleId}>Включите уведомления</h2>
        <p id={descriptionId}>Получайте уведомления на этом устройстве.</p>
        {canEnable ? (
          <ul className={styles.benefits} role="list" aria-label="Что будет в уведомлениях">
            <li>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="8.5" />
                <path d="M7 5.1a7.6 7.6 0 0 1-1.9 11.9M17 18.9a7.6 7.6 0 0 1 1.9-11.9" />
              </svg>
              <span>Игры</span>
            </li>
            <li>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M7 3v4M17 3v4M3 10h18" strokeLinecap="round" />
              </svg>
              <span>Записи на корт</span>
            </li>
            <li>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path
                  d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H10l-5 3 1-5a7.5 7.5 0 0 1 4-13h3a7.5 7.5 0 0 1 7.5 7.5Z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Сообщения</span>
            </li>
          </ul>
        ) : null}
        {state === 'needs_install' ? (
          <p className={styles.hint}>
            На iPhone откройте сайт в Safari, нажмите «Поделиться» → «На экран Домой». Затем
            откройте приложение с иконки и включите уведомления.
          </p>
        ) : state === 'denied' ? (
          <p className={styles.hint}>
            {clientPlatform === 'android'
              ? 'Разрешите уведомления для ПадлхАБ в настройках телефона и вернитесь в приложение.'
              : 'Разрешите уведомления в настройках сайта в браузере и вернитесь на главную.'}
          </p>
        ) : null}
        {devicePush?.error || error ? (
          <p className={styles.error} role="alert">
            {devicePush?.error ?? error}
          </p>
        ) : null}
        {canEnable ? (
          <button className={styles.primary} type="button" disabled={pending} onClick={enable}>
            {pending ? <span className={styles.spinner} aria-hidden="true" /> : null}
            {pending ? 'Подключаем…' : 'Включить уведомления'}
          </button>
        ) : null}
        <button className={styles.later} type="button" onClick={() => setDismissed(true)}>
          {canEnable ? 'Позже' : 'Понятно'}
        </button>
      </div>
    </dialog>
  );
}
