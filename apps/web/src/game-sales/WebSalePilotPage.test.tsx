// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { components } from '@phub/api-contracts';
import f from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { App } from '../App.js';
import type { AuthenticatedSession, AuthGateway, HomeBase } from '../auth-gateway.js';
import { localPilot, pilotPath, type PilotRead, type WebSalePilot } from './useWebSalePilot.js';

type Checkout = components['schemas']['GameSaleCheckout'];
type Ready = Extract<PilotRead['gameOrders'], { state: 'ready' }>;
const active = {
  tenantId: f.profile.tenantId,
  userId: '00000000-0000-4000-8000-000000000044',
  grantId: '00000000-0000-4000-8000-000000000045',
};
const session: AuthenticatedSession = {
  context: {
    user: { id: active.userId, displayName: 'Игрок' },
    tenant: { id: active.tenantId, key: 'local-padel', name: 'Учебный клуб' },
    roles: ['client'],
    permissions: ['games.play'],
  },
};
const base: HomeBase = {
  snapshot: {
    version: 'home',
    generatedAt: '2030-01-15T09:02:00Z',
    source: 'LOCAL_PROJECTION',
    completeness: 'PARTIAL',
  },
  viewerUserId: active.userId,
  quickActions: [],
  communities: { status: 'UNAVAILABLE' },
  promotions: { status: 'UNAVAILABLE' },
  locations: [],
  additionalLinks: [],
  capabilities: { canCreateGame: false, canManageTournaments: false, canViewCommunities: false },
};
const { orderId } = f.paid;
const detailPath = '/game-sales/orders/' + orderId;
const unknown = f.unknown as Checkout;
const paid: Checkout = {
  ...unknown,
  order: f.paid as Checkout['order'],
  nextAction: 'view_booking',
};
const started: Checkout = {
  ...unknown,
  order: { ...unknown.order, version: 1, paymentStatus: 'not_started' },
  nextAction: 'request_payment',
};
const selection = {
  stationId: f.offer.stationId,
  courtId: f.offer.courtId,
  serviceId: f.offer.serviceId,
  day: '2030-01-16',
  stationName: 'Учебная станция',
  courtName: 'Корт 2',
  terms: { version: 1, text: 'Условия учебного заказа' },
  receiptContact: { verified: true, id: f.create.receiptContactId },
  quoteId: f.offer.quoteId,
  operationKey: '00000000-0000-4000-8000-000000000046',
};
const key = '00000000-0000-4000-8000-000000000047';
function feed(checkout: Checkout | null): PilotRead & { gameOrders: Ready } {
  const common = { orderId, version: checkout?.order.version ?? 0, operationKey: key };
  return {
    contractVersion: 1,
    owner: 'LK2',
    salesEnabled: true,
    checkout: selection,
    gameOrders: {
      state: 'ready',
      active,
      freshUntil: '2030-01-15T09:04:00Z',
      accessUntil: '2030-01-15T09:05:00Z',
      entries: checkout
        ? [
            {
              access: active,
              station: selection.stationName,
              court: selection.courtName,
              timeZone: f.offer.timeZone,
              order: checkout.order,
              refunds: checkout.refunds,
              result: 'unknown',
            },
          ]
        : [],
    },
    ...(checkout && checkout.nextAction !== 'view_booking' ? { recover: common } : {}),
    cancellable: checkout
      ? [
          {
            ...common,
            owner: 'LK2',
            grantId: active.grantId,
            allowed: true,
            previousDecision: 'none',
          },
        ]
      : [],
  };
}
type Options = RequestInit & { idempotencyKey?: string; retryOnUnauthorized?: boolean };
function fixture(initial: Checkout | null = paid) {
  const gate = { data: feed(initial), value: initial, grantId: active.grantId as string | null };
  const listeners = new Set<() => void>();
  const request = vi.fn(async (path: string, options: Options = {}) => {
    await Promise.resolve();
    if (path.startsWith('/game-sales/offers?')) return { offers: [f.offer] };
    if (path === '/game-sales/holds') return f.hold;
    if (path === detailPath && options.cache === 'no-store') return gate.value;
    if (path === '/game-sales/orders') {
      gate.data = feed(unknown);
      gate.value = unknown;
    }
    throw new Error('test-lost-response');
  });
  const read = vi.fn(() => Promise.resolve(gate.data));
  const pilot: WebSalePilot = {
    client: { request } as unknown as WebSalePilot['client'],
    environment: 'test',
    contractVersion: 1,
    currentGrantId: () => gate.grantId,
    read,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const gateway = {
    restoreSession: vi.fn(() => Promise.resolve(session)),
    getHomeBase: () => Promise.resolve(base),
    getWebPushConfiguration: () => Promise.resolve({ enabled: false }),
    getBookingPreferences: () => Promise.resolve(null),
    getUpcomingBookings: () => Promise.resolve({ state: 'UNAVAILABLE' }),
    getSelfProfile: () => Promise.reject(new Error('test-unavailable')),
    listBookingRecommendations: () => Promise.resolve({ items: [] }),
    listNotifications: () => Promise.resolve({ items: [], unreadCount: 0 }),
    listProfileFriendRequests: () => Promise.resolve({ items: [] }),
  };
  function show(path = detailPath) {
    window.history.replaceState({}, '', path);
    return render(
      <App gateway={gateway as unknown as AuthGateway} tenantKey="local-padel" salePilot={pilot} />,
    );
  }
  return {
    gate,
    pilot,
    gateway,
    show,
    read,
    request,
    posts: () => request.mock.calls.filter(([, opt]) => opt?.method === 'POST'),
    invalidate: () =>
      act(() => {
        listeners.forEach((fn) => fn());
      }),
  };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-01-15T09:03:00Z'));
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '1');
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '0');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});
it('requires explicit local test injection, V1 and no production or real-account preview', () => {
  const { pilot } = fixture();
  expect(localPilot(undefined)).toBeUndefined();
  expect(localPilot(pilot)).toBe(pilot);
  expect(localPilot({ ...pilot, contractVersion: 2 } as unknown as WebSalePilot)).toBeUndefined();
  expect(localPilot({ ...pilot, environment: 'live' } as unknown as WebSalePilot)).toBeUndefined();
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '0');
  expect(localPilot(pilot)).toBeUndefined();
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '1');
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
  expect(localPilot(pilot)).toBeUndefined();
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '0');
  vi.stubEnv('PROD', true);
  expect(localPilot(pilot)).toBeUndefined();
  expect(pilotPath('/game-sales/orders/foreign')).toBeNull();
});
it('connects the authenticated Home tab to the correct order, and keeps it readable when stopped', async () => {
  const s = fixture();
  s.show('/');
  fireEvent.click(await screen.findByRole('tab', { name: 'Мои записи' }));
  expect(await screen.findByText('Оформить закрытую игру')).toBeVisible();
  fireEvent.click(await screen.findByText('Открыть заказ'));
  expect(await screen.findByText('Отменить игру')).toBeVisible();
  expect(window.location.pathname).toBe(detailPath);
  s.gate.data.salesEnabled = false;
  s.gate.data.cancellable = [];
  s.invalidate();
  expect(await screen.findByText('Платёж получен')).toBeVisible();
  expect(screen.queryByText('Отменить игру')).toBeNull();
  fireEvent.click(screen.getByText('К моим записям'));
  expect(await screen.findByRole('tab', { name: 'Мои записи' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await screen.findByText('Открыть заказ')).toBeVisible();
  expect(screen.queryByText('Оформить закрытую игру')).toBeNull();
  expect(s.posts()).toEqual([]);
});
it('accepts a verified contact reference and price only after consent, recovering the original order after loss', async () => {
  const s = fixture(null);
  s.show('/game-sales/new');
  fireEvent.click(await screen.findByText(/Проверить цену/));
  const accept = await screen.findByRole('button', { name: /Оформить за/ });
  expect(accept).toBeDisabled();
  expect(screen.getByText(f.offer.sellerDisplayName)).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(accept);
  fireEvent.click(accept);
  expect(await screen.findByText(/Проверяем платёж/)).toBeVisible();
  expect(s.posts()).toEqual([
    [
      '/game-sales/holds',
      expect.objectContaining({
        idempotencyKey: 'hold.' + selection.operationKey,
        retryOnUnauthorized: false,
      }),
    ],
    [
      '/game-sales/orders',
      expect.objectContaining({
        idempotencyKey: 'create.' + selection.operationKey,
        retryOnUnauthorized: false,
      }),
    ],
  ]);
  const body = s.posts()[1]?.[1]?.body;
  expect(typeof body === 'string' && JSON.parse(body)).toEqual(f.create);
  expect(JSON.stringify(sessionStorage)).not.toContain(f.create.receiptContactId);
  expect(JSON.stringify(sessionStorage)).not.toContain(active.userId);
  expect(document.body).not.toHaveTextContent('test-lost-response');
  expect(screen.queryByText(/Оплатить весь корт/)).toBeNull();
});
it('confirms cancellation explicitly, sends one versioned command and remains read-only across reload', async () => {
  const s = fixture();
  const view = s.show();
  fireEvent.click(await screen.findByText('Отменить игру'));
  fireEvent.click(screen.getByText('Сохранить игру'));
  expect(s.posts()).toEqual([]);
  fireEvent.click(screen.getByText('Отменить игру'));
  const confirm = screen.getByText('Подтвердить отмену');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(s.posts()).toHaveLength(1));
  expect(s.posts()[0]).toEqual([
    detailPath + '/cancellations',
    expect.objectContaining({
      idempotencyKey: 'cancel.' + key,
      retryOnUnauthorized: false,
      body: JSON.stringify({ expectedVersion: f.paid.version, reason: 'customer_request' }),
    }),
  ]);
  view.unmount();
  s.show();
  expect(await screen.findByText('Платёж получен')).toBeVisible();
  expect(screen.getByText(/Не повторяйте операцию/)).toBeVisible();
  expect(screen.queryByText('Отменить игру')).toBeNull();
  expect(s.posts()).toHaveLength(1);
});
it('never reissues a payment after an unknown response, even if the first GET still returns not_started', async () => {
  const s = fixture(started);
  s.show('/game-sales/new');
  const btn = await screen.findByText(/Оплатить весь корт/);
  fireEvent.click(btn);
  fireEvent.click(btn);
  await waitFor(() => expect(s.posts()).toHaveLength(1));
  expect(s.posts()[0]).toEqual([
    detailPath + '/attempts',
    expect.objectContaining({
      idempotencyKey: 'attempt.' + key,
      retryOnUnauthorized: false,
      body: JSON.stringify({ expectedVersion: 1 }),
    }),
  ]);
  expect(await screen.findByText('Обновить статус')).toBeVisible();
  expect(screen.queryByText(/Оплатить весь корт/)).toBeNull();
  s.gate.data = feed(unknown);
  s.gate.value = unknown;
  fireEvent.click(screen.getByText('Обновить статус'));
  expect(await screen.findByText(/Проверяем платёж/)).toBeVisible();
  expect(s.posts()).toHaveLength(1);
});
it.each([
  'owner',
  'contract',
  'tenant',
  'user',
  'grant',
  'entry',
  'expiry',
  'permission',
  'duplicate',
] as const)('denies %s mismatches before reading an order', async (kind) => {
  const s = fixture();
  const data = s.gate.data;
  const rows = data.gameOrders.entries;
  if (kind === 'owner') Object.assign(data, { owner: 'LK1' });
  if (kind === 'contract') Object.assign(data, { contractVersion: 2 });
  if (kind === 'tenant') data.gameOrders.active = { ...active, tenantId: active.userId };
  if (kind === 'user') data.gameOrders.active = { ...active, userId: active.tenantId };
  if (kind === 'grant') s.gate.grantId = active.userId;
  if (kind === 'entry')
    data.gameOrders.entries = rows.map((e) => ({
      ...e,
      access: { ...active, userId: active.tenantId },
    }));
  if (kind === 'expiry') data.gameOrders.accessUntil = '2030-01-15T09:02:00Z';
  if (kind === 'permission')
    s.gateway.restoreSession.mockResolvedValue({
      ...session,
      context: { ...session.context, permissions: [] },
    });
  if (kind === 'duplicate') data.gameOrders.entries = [...rows, ...rows];
  s.show();
  await waitFor(() => expect(s.gateway.restoreSession).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
  expect(screen.queryByText('Отменить игру')).toBeNull();
  expect(s.request).not.toHaveBeenCalled();
});
it.each(['revoked', 'version', 'stopped', 'amount', 'grant', 'authority'] as const)(
  'rechecks %s on confirmation',
  async (kind) => {
    const s = fixture();
    s.show();
    fireEvent.click(await screen.findByText('Отменить игру'));
    if (kind === 'revoked') s.gate.grantId = null;
    if (kind === 'version') s.gate.value = { ...paid, order: { ...paid.order, version: 4 } };
    if (kind === 'stopped') {
      s.gate.data.salesEnabled = false;
      s.gate.data.cancellable = [];
    }
    if (kind === 'amount')
      s.gate.value = { ...paid, order: { ...paid.order, amountMinor: 400000 } };
    if (kind === 'grant') s.gate.grantId = active.userId;
    if (kind === 'authority') s.gate.data.cancellable = [];
    fireEvent.click(screen.getByText('Подтвердить отмену'));
    await act(async () => {});
    expect(s.posts()).toEqual([]);
  },
);
it('drops delayed details immediately when a grant is revoked', async () => {
  const s = fixture();
  let resolve!: (value: Checkout) => void;
  s.request.mockImplementationOnce(
    () =>
      new Promise<Checkout>((done) => {
        resolve = done;
      }),
  );
  s.show();
  await waitFor(() => expect(s.request).toHaveBeenCalledTimes(1));
  s.gate.grantId = null;
  s.invalidate();
  act(() => resolve(paid));
  expect(screen.getByText('Запись недоступна')).toBeVisible();
  expect(screen.queryByText(/Учебная станция/)).toBeNull();
});
it('does not silently enable a release build or a payment without a verified contact', async () => {
  const s = fixture(null);
  vi.stubEnv('PROD', true);
  const closed = s.show('/game-sales/new');
  expect(await screen.findByText(/Проверьте адрес/)).toBeVisible();
  expect(s.read).not.toHaveBeenCalled();
  closed.unmount();
  vi.stubEnv('PROD', false);
  s.gate.data.checkout = { ...selection, receiptContact: null };
  s.show('/game-sales/new');
  fireEvent.click(await screen.findByText(/Проверить цену/));
  await screen.findByText(f.offer.sellerDisplayName);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText(/Оформить за/)).toBeNull();
  expect(s.posts().map(([path]) => path)).toEqual(['/game-sales/holds']);
});
it('does not reuse consent after the receipt contact or terms change', async () => {
  const s = fixture(null);
  s.show('/game-sales/new');
  fireEvent.click(await screen.findByText(/Проверить цену/));
  fireEvent.click(await screen.findByRole('checkbox'));
  s.gate.data.checkout = {
    ...selection,
    receiptContact: { verified: true, id: active.grantId },
    terms: { version: 2, text: 'Другие условия' },
  };
  fireEvent.click(screen.getByText(/Оформить за/));
  expect(await screen.findByText('Проверить резерв')).toBeVisible();
  expect(s.posts().map(([path]) => path)).toEqual(['/game-sales/holds']);
});
it('persists a lost reservation marker through remount and sends no new POST', async () => {
  const s = fixture(null);
  s.request.mockResolvedValueOnce({ offers: [f.offer] }).mockRejectedValueOnce(new Error('lost'));
  const mount = s.show('/game-sales/new');
  fireEvent.click(await screen.findByText(/Проверить цену/));
  expect(await screen.findByText('Проверить резерв')).toBeVisible();
  mount.unmount();
  s.show('/game-sales/new');
  expect(await screen.findByText('Проверить резерв')).toBeVisible();
  expect(screen.queryByText(/Проверить цену/)).toBeNull();
  expect(s.posts()).toHaveLength(1);
});
it('rejects a stopped sale while an authorized payment check is in flight', async () => {
  const s = fixture(started);
  s.show();
  const button = await screen.findByText(/Оплатить весь корт/);
  let deliver!: (value: Checkout) => void;
  s.request.mockImplementationOnce(
    () =>
      new Promise<Checkout>((done) => {
        deliver = done;
      }),
  );
  fireEvent.click(button);
  await waitFor(() => expect(s.request).toHaveBeenCalledTimes(2));
  s.gate.data.salesEnabled = false;
  s.invalidate();
  act(() => deliver(started));
  expect(await screen.findByText('Не начата')).toBeVisible();
  expect(screen.queryByText(/Оплатить весь корт/)).toBeNull();
  expect(s.posts()).toEqual([]);
});
it.each(['freshUntil', 'accessUntil'])(
  'never inherits a missing %s from an earlier snapshot at confirmation',
  async (field) => {
    const s = fixture();
    s.show();
    fireEvent.click(await screen.findByText('Отменить игру'));
    const incomplete = feed(paid);
    Reflect.deleteProperty(incomplete.gameOrders, field);
    s.read.mockResolvedValueOnce(incomplete);
    fireEvent.click(screen.getByText('Подтвердить отмену'));
    await waitFor(() => expect(s.read).toHaveBeenCalledTimes(3));
    expect(s.posts()).toEqual([]);
  },
);
it('does not send after the shorter grant expires while the SDK is reloading the order', async () => {
  const s = fixture();
  s.show();
  fireEvent.click(await screen.findByText('Отменить игру'));
  const shorter = feed(paid);
  shorter.gameOrders.accessUntil = '2030-01-15T09:03:01Z';
  s.read.mockResolvedValueOnce(shorter);
  s.request.mockImplementationOnce(() => {
    vi.setSystemTime(new Date(shorter.gameOrders.accessUntil));
    return Promise.resolve(paid);
  });
  fireEvent.click(screen.getByText('Подтвердить отмену'));
  await waitFor(() => expect(s.read).toHaveBeenCalledTimes(3));
  expect(s.posts()).toEqual([]);
});
it('does not reserve after the quote expires during the second access check', async () => {
  const s = fixture(null);
  s.gate.data.gameOrders.accessUntil = '2030-01-15T09:30:00Z';
  s.gate.data.gameOrders.freshUntil = '2030-01-15T09:15:00Z';
  s.show('/game-sales/new');
  const reserve = await screen.findByText(/Проверить цену/);
  s.read.mockResolvedValueOnce(s.gate.data).mockImplementationOnce(() => {
    vi.setSystemTime(new Date(f.offer.expiresAt));
    return Promise.resolve(s.gate.data);
  });
  fireEvent.click(reserve);
  expect(await screen.findByText('Проверить резерв')).toBeVisible();
  expect(s.posts()).toEqual([]);
});
it('still permits one explicitly authorized cancellation of a paid original when new admissions are stopped', async () => {
  const s = fixture();
  s.gate.data.salesEnabled = false;
  s.show();
  fireEvent.click(await screen.findByText('Отменить игру'));
  expect(s.posts()).toEqual([]);
  const button = screen.getByText('Подтвердить отмену');
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(s.posts()).toHaveLength(1));
  expect(s.posts()[0]).toEqual([
    detailPath + '/cancellations',
    expect.objectContaining({
      idempotencyKey: 'cancel.' + key,
      body: JSON.stringify({ expectedVersion: f.paid.version, reason: 'customer_request' }),
    }),
  ]);
  expect(await screen.findByText('Платёж получен')).toBeVisible();
  expect(screen.queryByText('Отменить игру')).toBeNull();
});
it.each([
  { owner: 'LK1' },
  { allowed: false },
  { previousDecision: 'review' },
  { previousDecision: undefined },
  { grantId: active.userId },
  { version: 1 },
  { orderId: active.tenantId },
])(
  'denies a changed or ineligible original cancellation grant %j during a sales stop',
  async (change) => {
    const s = fixture();
    s.gate.data.salesEnabled = false;
    s.show();
    fireEvent.click(await screen.findByText('Отменить игру'));
    Object.assign(s.gate.data.cancellable[0]!, change);
    fireEvent.click(screen.getByText('Подтвердить отмену'));
    await waitFor(() => expect(s.read).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('Отменить игру')).toBeNull();
    expect(s.posts()).toEqual([]);
  },
);
it.each([
  ['pending payment', started],
  ['unknown payment', unknown],
  ['uncertain receipt', { ...paid, order: { ...paid.order, receiptStatus: 'unknown' } }],
  ['cancellation review', { ...paid, order: { ...paid.order, bookingStatus: 'review' } }],
] as const)('leaves %s read-only when new sales are stopped', async (_, value) => {
  const s = fixture(value);
  s.gate.data.salesEnabled = false;
  s.show();
  expect(await screen.findByText('Обновить статус')).toBeVisible();
  expect(screen.queryByText('Отменить игру')).toBeNull();
  expect(screen.queryByText(/Оплатить весь корт/)).toBeNull();
  expect(s.posts()).toEqual([]);
});
