import type { AuthGateway, WebPushEndpointRegistration } from './auth-gateway.js';

const REGISTRATION_KEY = 'phub.webPush.confirmation';
const INSTALLATION_STORAGE_KEY = 'phub.webPush.installationId';

export type WebPushBrowserState =
  'unsupported' | 'needs_install' | 'default' | 'denied' | 'ready' | 'subscribed';

/**
 * iOS and iPadOS only deliver Web Push to a web app that the person added to the Home Screen, and the
 * permission prompt does not exist in a Safari tab at all. iPadOS 13 and newer report a desktop
 * `Macintosh` user agent, so the touch capability is what separates an iPad from a Mac.
 */
export type IosHomeScreenState = 'not_ios' | 'needs_home_screen' | 'home_screen';

interface IosBrowserFacts {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  /** `true` only in an iOS Home Screen web app; the display-mode media query covers the rest. */
  readonly standalone: boolean;
}

export function iosHomeScreenState(
  facts: IosBrowserFacts,
  standaloneDisplayMode: boolean,
): IosHomeScreenState {
  const isIos =
    /iPad|iPhone|iPod/u.test(facts.userAgent) ||
    (/Macintosh/u.test(facts.userAgent) && facts.maxTouchPoints > 1);
  if (!isIos) return 'not_ios';
  return facts.standalone || standaloneDisplayMode ? 'home_screen' : 'needs_home_screen';
}

function currentIosHomeScreenState(): IosHomeScreenState {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'not_ios';
  const standaloneDisplayMode =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches);
  return iosHomeScreenState(
    {
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: (navigator as Navigator & { readonly standalone?: boolean }).standalone === true,
    },
    standaloneDisplayMode,
  );
}

function fallbackUuid(): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`;
}

function getOrCreateInstallationId(): string {
  const stored = localStorage.getItem(INSTALLATION_STORAGE_KEY);
  if (stored) return stored;
  const installationId =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : fallbackUuid();
  localStorage.setItem(INSTALLATION_STORAGE_KEY, installationId);
  return installationId;
}

function applicationServerKey(value: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replaceAll('-', '+').replaceAll('_', '/');
  const decoded = atob(base64);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function serviceWorkerScriptUrl(value: string): URL {
  const url = new URL(value, window.location.origin);
  if (url.origin !== window.location.origin)
    throw new Error('WEB_PUSH_SERVICE_WORKER_CROSS_ORIGIN');
  return url;
}

function registrationInput(
  installationId: string,
  subscription: PushSubscription,
  attribution: { readonly source?: string; readonly community?: string } = {},
): WebPushEndpointRegistration {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error('WEB_PUSH_SUBSCRIPTION_INVALID');
  }
  return {
    installationId,
    subscription: {
      endpoint: json.endpoint,
      expirationTime: json.expirationTime ?? null,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    },
    ...(attribution.source ? { source: attribution.source } : {}),
    ...(attribution.community ? { community: attribution.community } : {}),
  };
}

export function webPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function matchesServerKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current || current.byteLength !== key.length) return false;
  const bytes = new Uint8Array(current);
  return key.every((value, index) => bytes[index] === value);
}

// An old browser subscription can outlive the server database. Keep only a digest
// of the last acknowledged registration, never the address or account identifiers.
async function confirmation(
  scope: string,
  installationId: string,
  subscription: PushSubscription,
  publicKey: string,
): Promise<string> {
  const data = JSON.stringify([scope, installationId, subscription.endpoint, publicKey]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export async function getWebPushBrowserState(
  serviceWorkerUrl: string,
  scope: string,
  publicKey?: string,
): Promise<WebPushBrowserState> {
  // Checked before `webPushSupported`: a Safari tab on iOS reports no usable PushManager, and calling
  // that "unsupported" would hide the one instruction that makes push work there.
  if (currentIosHomeScreenState() === 'needs_home_screen') return 'needs_install';
  if (!webPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'default') return 'default';
  serviceWorkerScriptUrl(serviceWorkerUrl);
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return 'ready';
  const subscription = await registration.pushManager.getSubscription();
  const installationId = localStorage.getItem(INSTALLATION_STORAGE_KEY);
  if (
    !subscription ||
    !publicKey ||
    !installationId ||
    !matchesServerKey(subscription, applicationServerKey(publicKey))
  )
    return 'ready';
  const expected = await confirmation(scope, installationId, subscription, publicKey);
  return localStorage.getItem(REGISTRATION_KEY) === expected ? 'subscribed' : 'ready';
}

async function activatedRegistration(
  registration: ServiceWorkerRegistration,
): Promise<ServiceWorkerRegistration> {
  if (registration.active) return registration;
  // `register()` resolves while the very first script is still installing. `PushManager.subscribe`
  // requires an activated worker, so wait for the pending worker instead of losing the user's tap.
  const pending = registration.installing ?? registration.waiting;
  if (!pending) return registration;
  await navigator.serviceWorker.ready;
  return registration;
}

export async function enableWebPush(input: {
  readonly gateway: AuthGateway;
  readonly publicKey: string;
  readonly scope: string;
  readonly serviceWorkerUrl: string;
  /** Community attribution from the LK1 hand-off; absent for the generic notifications page. */
  readonly source?: string;
  readonly community?: string;
}): Promise<void> {
  if (!webPushSupported()) throw new Error('WEB_PUSH_UNSUPPORTED');
  // An iOS tab has no push at all, and the permission prompt is the person's one-time decision: refuse
  // before it is spent, so the same tap works after the app is added to the Home Screen.
  if (currentIosHomeScreenState() === 'needs_home_screen')
    throw new Error('WEB_PUSH_HOME_SCREEN_REQUIRED');
  // The same-origin service worker contract is checked before the browser permission prompt so a
  // misconfigured URL cannot consume the one-time user decision.
  const scriptUrl = serviceWorkerScriptUrl(input.serviceWorkerUrl);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('WEB_PUSH_PERMISSION_DENIED');
  const registration = await activatedRegistration(
    await navigator.serviceWorker.register(scriptUrl.pathname, { scope: '/' }),
  );
  const key = applicationServerKey(input.publicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !matchesServerKey(subscription, key)) {
    // Validate the replacement before dropping the old subscription. Only an
    // explicit enable action may rotate or associate a device with an account.
    await crypto.subtle.importKey('raw', key, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'verify',
    ]);
    if (!(await subscription.unsubscribe())) throw new Error('WEB_PUSH_UNSUBSCRIBE_FAILED');
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  const installationId = getOrCreateInstallationId();
  const receipt = await confirmation(input.scope, installationId, subscription, input.publicKey);
  const acknowledged = await input.gateway.registerWebPushEndpoint(
    registrationInput(installationId, subscription, {
      ...(input.source ? { source: input.source } : {}),
      ...(input.community ? { community: input.community } : {}),
    }),
  );
  if (acknowledged.status !== 'ACTIVE' || acknowledged.installationId !== installationId)
    throw new Error('WEB_PUSH_REGISTRATION_FAILED');
  localStorage.setItem(REGISTRATION_KEY, receipt);
}

export async function disableWebPush(input: {
  readonly gateway: AuthGateway;
  readonly serviceWorkerUrl: string;
}): Promise<void> {
  if (!webPushSupported()) return;
  const installationId = localStorage.getItem(INSTALLATION_STORAGE_KEY);
  let revokeError: unknown;
  if (installationId) {
    try {
      await input.gateway.revokeWebPushEndpoint(installationId);
    } catch (error) {
      revokeError = error;
    }
  }
  serviceWorkerScriptUrl(input.serviceWorkerUrl);
  // The server may already have revoked consent even if browser cleanup fails.
  localStorage.removeItem(REGISTRATION_KEY);
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
  localStorage.removeItem(INSTALLATION_STORAGE_KEY);
  if (revokeError instanceof Error) throw revokeError;
  if (revokeError) throw new Error('WEB_PUSH_REVOKE_FAILED', { cause: revokeError });
}
