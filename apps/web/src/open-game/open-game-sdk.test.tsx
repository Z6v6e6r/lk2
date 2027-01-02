// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOpenSeatsClient, type PadlHubApiClient } from '@phub/api-sdk';
import { access, close, id, listing, stamp, underfilled } from './examples.js';
import { command, type Intent } from './open-game.js';
import { createOpenGamePreview, type OpenGameContext, type OpenGameHost } from './open-game-sdk.js';
import type { SeatJournal } from './seat-journal.js';
import { OpenGamesPage } from './OpenGamesPage.js';
import { createTestOrderDelivery } from './test-order-delivery.js';
import type { OrderNotice } from './order-notice.js';

type Roster = Parameters<OpenGameHost['context']>[0];
const before = close - 20 * 60000;

function body(value: unknown): unknown {
  if (typeof value !== 'string') throw Error('EXPECTED_SDK_JSON_BODY');
  return JSON.parse(value) as unknown;
}
function stand() {
  const g = listing();
  const r: Roster = {
    gameId: g.gameId,
    bookingId: id(40),
    stationId: id(41),
    courtId: id(42),
    rosterVersion: g.rosterVersion,
    status: g.status,
    startsAt: g.startsAt,
    recruitmentClosesAt: g.recruitmentClosesAt,
    topUpExpiresAt: g.topUpExpiresAt,
    seats: g.seats.map((s) => ({ ...s, seatVersion: 1 })),
    myOrders: [],
  };
  const ctx: OpenGameContext = {
    access: { ...access },
    gameId: g.gameId,
    rosterVersion: g.rosterVersion,
    station: g.station,
    court: g.court,
    endsAt: g.endsAt,
    freshUntil: stamp(30),
    organizer: false,
    seller: g.mine.seller,
    terms: g.mine.terms,
    receiptContactId: id(5),
    keys: { apply: id(7) },
    seatOffer: { ...g.mine.seatOffer!, quoteId: id(34) },
  };
  const request = vi.fn<PadlHubApiClient['request']>().mockResolvedValue(r);
  let onInvalidate = () => {};
  const host: OpenGameHost = {
    environment: 'test',
    active: () => access,
    subscribe(listener) {
      onInvalidate = listener;
      return () => {};
    },
    client: createOpenSeatsClient({
      request: <T,>(...args: Parameters<PadlHubApiClient['request']>) =>
        request(...args) as Promise<T>,
    }),
    gameIds: () => [r.gameId],
    context: () => ctx,
  };
  const preview = createOpenGamePreview(host);
  async function prepare(intent: Intent) {
    const game = (await preview.read()).entries[0]!;
    return command(game, intent, Date.now())!;
  }
  function writes() {
    return request.mock.calls.filter(([, opt]) => opt?.method === 'POST');
  }
  function orders() {
    ctx.organizer = true;
    delete ctx.seatOffer;
    ctx.keys = {};
    r.myApplication = { applicationId: id(11), applicationVersion: 3, seat: 1, state: 'paid' };
    r.myOrders = [
      {
        orderId: id(12),
        orderVersion: 2,
        kind: 'seat',
        currency: 'RUB',
        paymentStatus: 'captured',
        seats: [1],
        amountMinor: 2501,
        documentIds: [id(60)],
      },
      {
        orderId: id(13),
        orderVersion: 3,
        kind: 'topup',
        currency: 'RUB',
        paymentStatus: 'partially_refunded',
        seats: [3, 4],
        amountMinor: 5000,
        documentIds: [id(61), id(62)],
      },
    ];
  }
  return { r, ctx, host, request, preview, prepare, writes, orders, notify: () => onInvalidate() };
}
beforeEach(() => {
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '1');
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '0');
  vi.spyOn(Date, 'now').mockReturnValue(before);
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('binds the confirmed seat to its registered quote and reads the original after a lost response', async () => {
  const x = stand();
  const prepared = await x.prepare('apply');
  x.request.mockResolvedValueOnce(x.r).mockRejectedValueOnce(Error('lost'));
  await expect(x.preview.send(prepared)).rejects.toThrow('lost');
  await x.preview.read();
  await expect(x.preview.send(prepared)).rejects.toThrow();
  expect(x.writes()).toHaveLength(1);
  const [path, opts] = x.writes()[0]!;
  expect(path).toBe('/game-sales/open-games/' + x.r.gameId + '/applications');
  expect(opts).toMatchObject({
    retryOnUnauthorized: false,
    idempotencyKey: id(7),
    cache: 'no-store',
  });
  expect(body(opts!.body)).toEqual({
    expectedVersion: 4,
    action: 'hold',
    seat: 3,
    quoteId: id(34),
    termsVersion: 2,
    acceptedAmountMinor: 2500,
    receiptContactId: id(5),
  });
});
it.each(['version', 'grant', 'quote', 'terms', 'seller', 'clock', 'seat'] as const)(
  'rejects a changed %s before the SDK command',
  async (what) => {
    const x = stand();
    const prepared = await x.prepare('apply');
    if (what === 'version') x.r.rosterVersion++;
    if (what === 'grant') x.host.active = () => ({ ...access, grantId: id(88) });
    if (what === 'quote') x.ctx.seatOffer!.quoteId = id(60);
    if (what === 'terms') x.ctx.terms = 'Изменённые правила';
    if (what === 'seller') x.ctx.seller = 'Другой продавец';
    if (what === 'clock') vi.mocked(Date.now).mockReturnValue(close + 1000);
    if (what === 'seat') x.r.seats[2]!.state = 'paid';
    await expect(x.preview.send(prepared)).rejects.toThrow();
    expect(x.writes()).toHaveLength(0);
  },
);
it('publishes the assigned ID through its host once and does not issue a pay action', async () => {
  const x = stand();
  x.r.status = 'draft';
  x.r.seats.forEach((s) => (s.state = 'available'));
  x.ctx.organizer = true;
  x.ctx.keys = { create: id(22) };
  x.ctx.seatOffer!.holdId = id(45);
  x.ctx.seatOffer!.seats = [1];
  x.host.gameIds = () => [];
  x.host.drafts = () => [x.r];
  const onCreated = vi.fn();
  x.host.onCreated = onCreated;
  const prepared = await x.prepare('create');
  x.request.mockResolvedValueOnce({ ...x.r, gameId: id(93) });
  await x.preview.send(prepared);
  expect(onCreated).toHaveBeenCalledWith(id(4), id(93));
  expect(x.writes()).toHaveLength(1);
  expect(body(x.writes()[0]![1]!.body)).toMatchObject({
    quoteId: id(34),
    holdId: id(45),
  });
});
it.each(['queue', 'leave', 'acceptInvite', 'acceptTopUp', 'declineTopUp'] as const)(
  'projects %s through its one D02 command',
  async (intent) => {
    const x = stand();
    if (intent === 'queue') x.r.seats.forEach((s) => (s.state = 'paid'));
    if (intent === 'leave')
      x.r.myApplication = {
        applicationId: id(17),
        applicationVersion: 2,
        state: 'queued',
        queuePosition: 1,
      };
    if (intent === 'acceptInvite') {
      x.r.seats[2]!.state = 'invited';
      x.r.myApplication = {
        applicationId: id(17),
        applicationVersion: 2,
        state: 'invited',
        seat: 3,
        expiresAt: stamp(-10),
      };
    }
    if (intent === 'acceptTopUp' || intent === 'declineTopUp') {
      vi.mocked(Date.now).mockReturnValue(close);
      x.orders();
      x.r.myOrders.pop();
      x.r.status = 'topup';
      x.r.topUpOffer = { ...underfilled(2).mine.topUpOffer!, currency: 'RUB' };
    }
    x.ctx.keys = { [intent]: id(90) };
    await x.preview.send(await x.prepare(intent));
    const [path, opts] = x.writes()[0]!;
    const suffix = {
      queue: 'applications',
      leave: 'departures',
      acceptInvite: 'acceptances',
      acceptTopUp: 'top-ups',
      declineTopUp: 'declines',
    }[intent];
    expect(path).toBe('/game-sales/open-games/' + x.r.gameId + '/' + suffix);
    expect(opts?.idempotencyKey).toBe(id(90));
    if (intent === 'queue')
      expect(body(opts!.body)).toEqual({ action: 'queue', expectedVersion: 4 });
    expect(x.writes()).toHaveLength(1);
  },
);

it('keeps the seat and top-up after exit with independent documents and an exact partial return', async () => {
  const x = withDirectory();
  x.orders();
  x.request.mockImplementation((path) =>
    Promise.resolve(String(path).includes('/orders/') ? x.r.myOrders[1] : x.r),
  );
  x.r.status = 'cancelled';
  delete x.r.myApplication;
  x.ctx.organizer = false;
  x.ctx.refunds = [{ orderId: id(13), orderVersion: 3, returnedMinor: 250 }];
  render(<OpenGamesPage preview={x.preview} returning />);
  const personal = await screen.findByRole('region', { name: 'Ваше место' });
  const extra = screen.getByRole('region', { name: 'Ваша доплата' });
  expect(within(personal).getByText(/Оплачено/)).toBeVisible();
  expect(within(extra).getByText(/Возвращено 2,50/)).toBeVisible();
  expect(within(extra).getByText(/Частичный возврат/)).toBeVisible();
  fireEvent.click(within(extra).getByText(/Заказ и чеки/));
  expect(await within(extra).findByText(new RegExp(id(62)))).toBeVisible();
  expect(within(extra).queryByText(new RegExp(id(60)))).toBeNull();
  expect(screen.getByRole('button', { name: 'Мои' })).toHaveAttribute('aria-pressed', 'true');
  expect(x.writes()).toHaveLength(0);
});
it('does not infer an amount from partial status or document counts', async () => {
  const x = stand();
  x.orders();
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText('Уточняем сумму возврата.');
  expect(screen.queryByText(/Возвращено \d/)).toBeNull();
});
it.each(['partial', 'document', 'duplicate', 'owner', 'date', 'hold', 'status', 'grant'] as const)(
  'rejects mismatched %s records',
  async (field) => {
    const x = stand();
    x.orders();
    const o = x.r.myOrders[1]!;
    if (field === 'partial')
      x.ctx.refunds = [
        { orderId: o.orderId, orderVersion: o.orderVersion, returnedMinor: o.amountMinor },
      ];
    if (field === 'document') o.documentIds.push(id(60));
    if (field === 'duplicate') o.orderId = id(12);
    if (field === 'owner') x.ctx.access = { ...access, userId: id(77) };
    if (field === 'date') x.ctx.freshUntil = stamp(-21);
    if (field === 'hold') x.ctx.keys = { ...{ pay: id(32) }, create: id(22) };
    if (field === 'status') Object.assign(o, { paymentStatus: 'not_started' });
    if (field === 'grant') x.host.active = () => null;
    await expect(x.preview.read()).rejects.toThrow();
  },
);
it('reads only a listed original, rejects a changed document and discards a late response for a revoked session', async () => {
  const x = stand();
  x.orders();
  await x.preview.read();
  const own = x.r.myOrders[0]!;
  await expect(x.preview.order(x.r.gameId, id(99))).rejects.toThrow();
  expect(x.request).toHaveBeenCalledTimes(1);
  x.request.mockResolvedValueOnce(own).mockResolvedValueOnce({ ...own, documentIds: [id(59)] });
  await expect(x.preview.order(x.r.gameId, own.orderId)).resolves.toEqual(own);
  await expect(x.preview.order(x.r.gameId, own.orderId)).rejects.toThrow();
  x.request.mockImplementationOnce(() => {
    x.host.active = () => null;
    return Promise.resolve(own);
  });
  await expect(x.preview.order(x.r.gameId, own.orderId)).rejects.toThrow();
});
it('uses notifications and browser return only as a trigger to reread. Unknown status blocks new charges', async () => {
  const x = stand();
  x.orders();
  const o = x.r.myOrders[1]!;
  o.paymentStatus = 'unknown';
  render(<OpenGamesPage preview={x.preview} returning />);
  await screen.findByText('Проверяем оплату');
  expect(screen.queryByRole('button', { name: /Оплатить|Доплатить/ })).toBeNull();
  act(() => {
    window.dispatchEvent(new Event('pageshow'));
  });
  await screen.findByText('Проверяем оплату');
  o.paymentStatus = 'captured';
  x.r.status = 'confirmed';
  act(() => x.notify());
  await screen.findByText('Игра подтверждена');
  expect(x.writes()).toHaveLength(0);
  expect(x.request.mock.calls.length).toBeGreaterThanOrEqual(3);
  x.host.active = () => null;
  act(() => x.notify());
  await waitFor(() => expect(screen.queryByText('Игра подтверждена')).toBeNull());
  expect(screen.queryByText(/Документ №/)).toBeNull();
});
it('recovers the original lost creation by exact key and body without repeating a POST', async () => {
  const x = stand();
  x.r.status = 'draft';
  x.r.seats.forEach((s) => (s.state = 'available'));
  x.ctx.organizer = true;
  x.ctx.keys = { create: id(22) };
  x.ctx.seatOffer!.holdId = id(45);
  x.ctx.seatOffer!.seats = [1];
  x.host.gameIds = () => [];
  x.host.drafts = () => [x.r];
  const receipt = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ gameId: id(93) });
  x.host.readCreation = receipt;
  x.host.onCreated = (draftId, gameId) => {
    expect(draftId).toBe(id(4));
    x.host.gameIds = () => [gameId];
    x.host.drafts = () => [];
    x.ctx.gameId = gameId;
    x.ctx.keys = {};
    delete x.ctx.seatOffer;
    x.r.gameId = gameId;
    x.r.myApplication = { applicationId: id(15), applicationVersion: 1, state: 'pending', seat: 1 };
    x.r.seats[0]!.state = 'pending';
    x.r.myOrders = [
      {
        orderId: id(16),
        orderVersion: 1,
        kind: 'seat',
        currency: 'RUB',
        paymentStatus: 'pending',
        seats: [1],
        amountMinor: 2500,
        documentIds: [],
      },
    ];
  };
  x.request.mockRejectedValueOnce(Error('lost'));
  await expect(x.preview.send(await x.prepare('create'))).rejects.toThrow('lost');
  await expect(x.preview.read()).resolves.toMatchObject({ creationPending: true, entries: [] });
  const game = (await x.preview.read()).entries[0]!;
  expect(receipt).toHaveBeenLastCalledWith(body(x.writes()[0]![1]!.body), id(22));
  expect(game.gameId).toBe(id(93));
  expect(game.mine.myOrders?.[0]?.paymentStatus).toBe('pending');
  expect(command(game, 'pay', before)).toBeUndefined();
  expect(x.writes()).toHaveLength(1);
  expect(x.request.mock.calls.at(-1)?.[0]).toBe('/game-sales/open-games/' + id(93));
});
it('allows the fifth player to queue until the deadline and leave a full confirmed game', async () => {
  const x = stand();
  x.r.status = 'confirmed';
  x.ctx.keys = { queue: id(35) };
  expect(await x.prepare('queue')).toBeUndefined();
  x.r.seats.forEach((s) => (s.state = 'paid'));
  const prepared = await x.prepare('queue');
  expect(prepared).toBeDefined();
  expect(command((await x.preview.read()).entries[0]!, 'queue', close)).toBeUndefined();
  await x.preview.send(prepared);
  x.r.myApplication = {
    state: 'queued',
    applicationId: id(86),
    applicationVersion: 1,
    queuePosition: 1,
  };
  x.ctx.keys = { leave: id(36) };
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText('Вы в очереди · №1');
  fireEvent.click(screen.getByRole('button', { name: 'Покинуть очередь' }));
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
  await waitFor(() => expect(x.writes()).toHaveLength(2));
  expect(x.writes()[1]?.[0]).toMatch(/departures$/);
});
it('reads the original order while a paid departure is reconciled, then preserves its receipt', async () => {
  const x = stand();
  x.orders();
  x.r.myOrders.pop();
  x.r.status = 'reconciling';
  x.ctx.organizer = false;
  x.r.myApplication = { state: 'pending', seat: 1, applicationId: id(77), applicationVersion: 2 };
  x.r.seats[0]!.state = 'pending';
  render(<OpenGamesPage preview={x.preview} returning />);
  await screen.findByText('Проверяем возврат');
  delete x.r.myApplication;
  x.r.myOrders[0]!.paymentStatus = 'refunded';
  x.r.status = 'recruiting';
  x.r.seats[0]!.state = 'available';
  act(() => x.notify());
  await screen.findByText('Деньги возвращены');
  expect(screen.getByText('Заказ и чеки · 1')).toBeInTheDocument();
  expect(x.writes()).toHaveLength(0);
});
it('rejects a mutable access grant changed by the host while the request is in flight', async () => {
  const x = stand();
  const current = { ...access };
  x.host.active = () => current;
  x.host.gameIds = () => {
    current.grantId = id(76);
    x.ctx.access = { ...current };
    return [x.r.gameId];
  };
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.request).not.toHaveBeenCalled();
});

function withDirectory() {
  const x = stand();
  const index = {
    access: { ...access },
    freshUntil: stamp(-15),
    games: [{ gameId: x.r.gameId, rosterVersion: x.r.rosterVersion }],
    pendingCreations: [] as { draftId: string; operationKey: string }[],
  };
  const directory = vi.fn(() => Promise.resolve(index));
  const fallback = vi.fn(() => [x.r.gameId]);
  x.host.directory = directory;
  x.host.gameIds = fallback;
  const price = {
    ...x.ctx.seatOffer!,
    quoteId: id(52),
    offerId: id(52),
    expiresAt: stamp(-18),
    amountMinor: 2123,
  };
  const prices = vi.fn<NonNullable<OpenGameContext['seatQuote']>>((target) =>
    Promise.resolve({ target, offer: price }),
  );
  x.ctx.seatQuote = prices;
  const preview = createOpenGamePreview(x.host);
  return { ...x, preview, index, directory, fallback, price, prices };
}

it('reads the scoped directory and limits the quote and order to the shorter owner expiry', async () => {
  const x = withDirectory();
  x.orders();
  const feed = await x.preview.read();
  expect(feed.freshUntil).toBe(x.index.freshUntil);
  expect(feed.entries[0]!.gameId).toBe(x.r.gameId);
  vi.mocked(Date.now).mockReturnValue(Date.parse(feed.freshUntil));
  await expect(x.preview.order(x.r.gameId, x.r.myOrders[0]!.orderId)).rejects.toThrow();
  expect(x.request).toHaveBeenCalledOnce();
  expect(x.fallback).not.toHaveBeenCalled();
});
it.each([
  'tenantId',
  'grantId',
  'userId',
  'expiry',
  'duplicate',
  'version',
  'bound',
  'missing',
  'failure',
  'changed',
] as const)('refuses a directory with %s and never falls back to unscoped ids', async (field) => {
  const x = withDirectory();
  if (field === 'userId' || field === 'grantId' || field === 'tenantId')
    x.index.access[field] = id(71);
  if (field === 'expiry') x.index.freshUntil = stamp(-21);
  if (field === 'duplicate') x.index.games.push({ ...x.index.games[0]! });
  if (field === 'version') x.index.games[0]!.rosterVersion = 0;
  if (field === 'bound')
    x.index.games = Array.from({ length: 101 }, (_, i) => ({
      gameId: id(i + 106),
      rosterVersion: 1,
    }));
  if (field === 'missing') x.directory.mockResolvedValueOnce(undefined as never);
  if (field === 'failure') x.directory.mockRejectedValueOnce(Error('lost'));
  if (field === 'changed')
    x.directory.mockImplementationOnce(() => {
      x.host.active = () => null;
      return Promise.resolve(x.index);
    });
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.request).not.toHaveBeenCalled();
  expect(x.fallback).not.toHaveBeenCalled();
});
it('discards an old directory after a notification even before starting roster reads', async () => {
  const x = withDirectory();
  const invalidate = vi.fn();
  const stop = x.preview.subscribe(invalidate);
  x.directory.mockImplementationOnce(() => {
    x.notify();
    return Promise.resolve(x.index);
  });
  await expect(x.preview.read()).rejects.toThrow();
  expect(invalidate).toHaveBeenCalledOnce();
  expect(x.request).not.toHaveBeenCalled();
  stop();
});
it.each([
  'missing',
  'different',
  'expired',
  'older',
  'changed',
  'failed',
  'notice',
  'unmount',
] as const)('sends no command if the repeated catalog is %s', async (field) => {
  const x = withDirectory();
  const stop = x.preview.subscribe(() => {});
  const action = command((await x.preview.read()).entries[0]!, 'apply', before)!;
  if (field === 'unmount') stop();
  if (field === 'missing') x.index.games = [];
  if (field === 'different') x.index.games[0]!.rosterVersion++;
  if (field === 'expired') x.index.freshUntil = stamp(-20);
  if (field === 'older') x.index.games[0]!.rosterVersion--;
  if (field === 'changed') x.index.access.grantId = id(77);
  if (field === 'failed') x.directory.mockRejectedValueOnce(Error('lost'));
  if (field === 'notice')
    x.host.context = () => {
      x.notify();
      return x.ctx;
    };
  await expect(x.preview.send(action)).rejects.toThrow();
  expect(x.writes()).toHaveLength(0);
  expect(x.fallback).not.toHaveBeenCalled();
  stop();
});
it('rejects stale versions even when the roster and directory both went back', async () => {
  const x = withDirectory();
  await x.preview.read();
  x.r.rosterVersion--;
  x.ctx.rosterVersion--;
  x.index.games[0]!.rosterVersion--;
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.request).toHaveBeenCalledOnce();
});
it('retains the highest accepted revision across an empty day only for the same grant', async () => {
  const x = withDirectory();
  const select = (v: number) => {
    x.r.rosterVersion = x.ctx.rosterVersion = v;
    x.index.games = [{ gameId: x.r.gameId, rosterVersion: v }];
  };
  select(5);
  await x.preview.read();
  x.index.games = [];
  await expect(x.preview.read()).resolves.toMatchObject({ entries: [] });
  select(4);
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.request).toHaveBeenCalledOnce();
  const grant = { ...access, grantId: id(93) };
  x.host.active = () => grant;
  x.ctx.access = x.index.access = grant;
  await expect(x.preview.read()).resolves.toMatchObject({ entries: [{ rosterVersion: 4 }] });
  expect(x.writes()).toHaveLength(0);
});
it('fails closed at the grant history limit without evicting older game revisions', async () => {
  const x = withDirectory();
  x.request.mockImplementation((path) =>
    Promise.resolve({ ...x.r, gameId: String(path).split('/').at(-1) }),
  );
  x.host.context = (r) => ({ ...x.ctx, gameId: r.gameId });
  for (let day = 0; day < 10; day++) {
    x.index.games = Array.from({ length: 100 }, (_, i) => ({
      gameId: id(1000 + day * 100 + i),
      rosterVersion: 4,
    }));
    await x.preview.read();
  }
  x.index.games = [{ gameId: id(2000), rosterVersion: 4 }];
  await expect(x.preview.read()).rejects.toThrow();
  x.r.rosterVersion = x.ctx.rosterVersion = 3;
  x.index.games = [{ gameId: id(1000), rosterVersion: 3 }];
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.request).toHaveBeenCalledTimes(1000);
});
it('keeps a creation unavailable after reload until both the original receipt and personal order are visible', async () => {
  const x = withDirectory();
  const draftId = id(81),
    key = id(88);
  x.index.pendingCreations = [{ draftId, operationKey: key }];
  const entry = x.index.games[0]!;
  x.index.games = [];
  const draft = { ...x.r, gameId: draftId, status: 'draft' as const };
  x.host.drafts = () => [draft];
  const lookup = vi
    .fn()
    .mockRejectedValueOnce(Error('lost'))
    .mockResolvedValue({ gameId: x.r.gameId });
  x.host.lookupCreation = lookup;
  const onCreated = vi.fn();
  x.host.onCreated = onCreated;
  const page = render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText(/Проверяем создание игры/);
  expect(lookup).toHaveBeenCalledWith(draftId, key);
  expect(x.request).not.toHaveBeenCalled();
  page.unmount();
  const reloaded = createOpenGamePreview(x.host);
  await expect(reloaded.read()).resolves.toMatchObject({ creationPending: true, entries: [] });
  x.index.games = [entry];
  const stillMissing = await reloaded.read();
  expect(stillMissing.creationPending).toBe(true);
  expect(onCreated).not.toHaveBeenCalled();
  x.orders();
  const actual = await reloaded.read();
  expect(actual.creationPending).toBe(false);
  expect(actual.entries[0]?.mine.myOrders?.[0]?.orderId).toBe(x.r.myOrders[0]?.orderId);
  await reloaded.read();
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect(onCreated).toHaveBeenCalledWith(draftId, x.r.gameId);
  expect(sessionStorage.length).toBe(0);
  expect(x.writes()).toHaveLength(0);
});
it.each(['grant', 'notice', 'expired'] as const)(
  'rejects a stale receipt after %s during lookup',
  async (field) => {
    const x = withDirectory();
    x.orders();
    const stop = x.preview.subscribe(() => {});
    x.index.pendingCreations = [{ draftId: id(75), operationKey: id(77) }];
    const onCreated = vi.fn();
    x.host.onCreated = onCreated;
    x.host.lookupCreation = () => {
      if (field === 'grant') x.host.active = () => ({ ...access, grantId: id(96) });
      if (field === 'notice') x.notify();
      if (field === 'expired') vi.mocked(Date.now).mockReturnValue(Date.parse(x.index.freshUntil));
      return Promise.resolve({ gameId: x.r.gameId });
    };
    await expect(x.preview.read()).rejects.toThrow();
    expect(onCreated).not.toHaveBeenCalled();
    expect(x.writes()).toHaveLength(0);
    stop();
  },
);
it('retains the lost draft lock without a lookup port after the directory stops returning its pending item', async () => {
  const x = withDirectory();
  x.index.games = [];
  x.index.pendingCreations = [{ draftId: x.r.gameId, operationKey: id(75) }];
  x.r.status = 'draft';
  x.host.drafts = () => [x.r];
  await expect(x.preview.read()).resolves.toMatchObject({ entries: [], creationPending: true });
  x.index.pendingCreations = [];
  await expect(x.preview.read()).resolves.toMatchObject({ entries: [], creationPending: true });
  expect(x.writes()).toHaveLength(0);
});

function invited() {
  const x = withDirectory();
  x.r.seats[2]!.state = 'invited';
  x.r.myApplication = {
    applicationId: id(55),
    applicationVersion: 3,
    seat: 3,
    state: 'invited',
    expiresAt: stamp(-16),
  };
  x.ctx.keys = { acceptInvite: id(56) };
  return x;
}
it.each(['apply', 'acceptInvite'] as const)(
  'reads the bound price twice for %s and never replays a lost reply',
  async (intent) => {
    const x = intent === 'apply' ? withDirectory() : invited();
    const game = (await x.preview.read()).entries[0]!;
    const action = command(game, intent, before)!;
    expect(x.prices).toHaveBeenCalledWith({
      access,
      gameId: x.r.gameId,
      stationId: x.r.stationId,
      receiptContactId: id(5),
      expectedVersion: 4,
      seat: 3,
      seatVersion: 1,
      ...(intent === 'apply'
        ? {}
        : { applicationId: id(55), applicationVersion: 3, inviteExpiresAt: stamp(-16) }),
    });
    expect(action.offer?.acceptedAmountMinor).toBe(2123);
    expect(x.writes()).toHaveLength(0);
    x.request.mockResolvedValueOnce(x.r).mockRejectedValueOnce(Error('lost'));
    await expect(x.preview.send(action)).rejects.toThrow('lost');
    expect(x.prices).toHaveBeenCalledTimes(2);
    expect(body(x.writes()[0]![1]!.body)).toEqual({
      expectedVersion: 4,
      ...(intent === 'apply' ? { action: 'hold', seat: 3 } : { applicationId: id(55) }),
      quoteId: id(52),
      receiptContactId: id(5),
      acceptedAmountMinor: 2123,
      termsVersion: 2,
    });
    await x.preview.read();
    await expect(x.preview.send(action)).rejects.toThrow();
    expect(x.writes()).toHaveLength(1);
  },
);

it.each([
  'reader',
  'timeout',
  'tenantId',
  'userId',
  'grantId',
  'gameId',
  'stationId',
  'receiptContactId',
  'expectedVersion',
  'seat',
  'seatVersion',
  'applicationId',
  'applicationVersion',
  'inviteExpiresAt',
  'seller',
  'wrong seat',
  'deadline',
  'expired',
  'quoteId',
  'price',
  'terms',
  'offer version',
  'hold',
] as const)('never falls back to a catalog price after missing or mismatched %s', async (field) => {
  const x = invited();
  if (field === 'reader') delete x.ctx.seatQuote;
  else if (field === 'timeout') x.prices.mockRejectedValueOnce(Error('unavailable'));
  else
    x.prices.mockImplementationOnce((target) => {
      const checked = { ...target, access: { ...target.access } };
      const offer = { ...x.price, seats: [...x.price.seats] };
      if (field === 'tenantId' || field === 'userId' || field === 'grantId')
        checked.access[field] = id(88);
      if (
        field === 'gameId' ||
        field === 'stationId' ||
        field === 'receiptContactId' ||
        field === 'applicationId'
      )
        checked[field] = id(77);
      if (field === 'expectedVersion' || field === 'seatVersion' || field === 'applicationVersion')
        checked[field] = 9;
      if (field === 'seat') checked.seat = 4;
      if (field === 'inviteExpiresAt') checked.inviteExpiresAt = stamp(-15);
      if (field === 'seller') offer.sellerName = 'Other';
      if (field === 'wrong seat') offer.seats = [4];
      if (field === 'deadline') offer.expiresAt = stamp(-15);
      if (field === 'expired') offer.expiresAt = stamp(-20);
      if (field === 'quoteId') offer.quoteId = id(77);
      if (field === 'price') offer.amountMinor = -1;
      if (field === 'terms') offer.termsVersion = 0;
      if (field === 'offer version') offer.rosterVersion = 3;
      if (field === 'hold') offer.holdId = id(80);
      return Promise.resolve({ target: checked, offer });
    });
  const g = (await x.preview.read()).entries[0]!;
  expect(g.mine.myApplication?.state).toBe('invited');
  expect(g.mine.seatOffer).toBeUndefined();
  expect(command(g, 'acceptInvite', before)).toBeUndefined();
  expect(x.writes()).toHaveLength(0);
});
it.each([
  'terms',
  'price',
  'contact',
  'station',
  'seat revision',
  'application',
  'invitation expiry',
  'quote expiry',
  'key',
  'clock',
  'lost price',
  'other session',
] as const)('blocks the accepted invitation before posting on changed %s', async (changed) => {
  const x = invited();
  const action = command((await x.preview.read()).entries[0]!, 'acceptInvite', before)!;
  if (changed === 'terms') x.price.termsVersion++;
  if (changed === 'price') x.price.amountMinor++;
  if (changed === 'contact') x.ctx.receiptContactId = id(84);
  if (changed === 'station') x.r.stationId = id(81);
  if (changed === 'seat revision') x.r.seats[2]!.seatVersion++;
  if (changed === 'application' && x.r.myApplication) x.r.myApplication.applicationVersion++;
  if (changed === 'invitation expiry' && x.r.myApplication?.state === 'invited')
    x.r.myApplication.expiresAt = stamp(-15);
  if (changed === 'quote expiry') x.price.expiresAt = stamp(-17);
  if (changed === 'key') x.ctx.keys.acceptInvite = id(70);
  if (changed === 'clock') vi.mocked(Date.now).mockReturnValue(Date.parse(x.price.expiresAt));
  if (changed === 'lost price') x.prices.mockRejectedValueOnce(Error('lost'));
  if (changed === 'other session')
    x.prices.mockImplementationOnce((target) => {
      x.host.active = () => ({ ...access, grantId: id(89) });
      return Promise.resolve({ target, offer: x.price });
    });
  await expect(x.preview.send(action)).rejects.toThrow();
  expect(x.writes()).toHaveLength(0);
});
it('keeps orders available without an eligible seat and never requests another player’s price', async () => {
  const x = withDirectory();
  x.orders();
  const feed = await x.preview.read();
  expect(feed.entries[0]!.mine.myOrders).toHaveLength(2);
  expect(feed.entries[0]!.mine.seatOffer).toBeUndefined();
  expect(x.prices).not.toHaveBeenCalled();
  expect(x.writes()).toHaveLength(0);
});
it('discards the open confirmation on a notification, keeps the invitation deadline and clears all details on signout', async () => {
  const x = invited();
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText('Вас пригласили');
  expect(screen.getByText('21,23 ₽')).toBeInTheDocument();
  expect(screen.getByRole('timer')).toHaveTextContent('4 мин 00 с');
  expect(screen.getByText(/Цена действует ещё 2 мин 00 с/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Принять приглашение' }));
  expect(screen.getByRole('button', { name: 'Подтвердить' })).toBeInTheDocument();
  x.prices.mockRejectedValueOnce(Error('missing'));
  act(() => x.notify());
  await screen.findByText(/Не удалось подтвердить цену/);
  expect(screen.queryByText('21,23 ₽')).toBeNull();
  expect(screen.queryByText('Подтвердить')).toBeNull();
  expect(screen.queryByText('Принять приглашение')).toBeNull();
  act(() => {
    window.dispatchEvent(new Event('pageshow'));
  });
  await screen.findByText('21,23 ₽');
  x.host.active = () => null;
  act(() => x.notify());
  await screen.findByText(/Не удалось проверить доступ/);
  expect(screen.queryByRole('article')).toBeNull();
  expect(x.writes()).toHaveLength(0);
});

it('keeps an uncertain seat read-only across updates, key rotation and late grants', async () => {
  const x = invited();
  const original = command((await x.preview.read()).entries[0]!, 'acceptInvite', before)!;
  x.request.mockResolvedValueOnce(x.r).mockRejectedValueOnce(Error('lost'));
  await expect(x.preview.send(original)).rejects.toThrow('lost');
  x.ctx.keys.acceptInvite = id(73);
  x.ctx.rosterVersion = ++x.r.rosterVersion;
  x.index.games[0]!.rosterVersion = x.r.rosterVersion;
  x.price.rosterVersion = x.r.rosterVersion;
  const g = (await x.preview.read()).entries[0]!;
  expect(g.mine.seatPending).toBe(true);
  expect(g.mine.seatOffer).toBeUndefined();
  expect(command(g, 'acceptInvite', before)).toBeUndefined();
  const other = { ...access, userId: id(72), grantId: id(71) };
  x.host.active = () => other;
  x.ctx.access = x.index.access = other;
  x.ctx.receiptContactId = id(60);
  x.ctx.keys = { apply: id(69) };
  delete x.r.myApplication;
  x.r.seats[2]!.state = 'available';
  x.price.amountMinor = 1900;
  const next = (await x.preview.read()).entries[0]!;
  expect(next.mine.seatPending).toBeUndefined();
  expect(next.mine.seatOffer?.amountMinor).toBe(1900);
  expect(x.writes()).toHaveLength(1);
});

it('completes the directory in four seconds even when one seat quote never resolves', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const x = withDirectory(),
      other = id(94);
    x.index.games.push({ gameId: other, rosterVersion: x.r.rosterVersion });
    x.host.context = (r) => ({ ...x.ctx, gameId: r.gameId });
    x.request.mockImplementation((path) =>
      Promise.resolve({ ...x.r, gameId: String(path).split('/').at(-1) }),
    );
    x.prices.mockImplementation((target) =>
      target.gameId === x.r.gameId
        ? new Promise(() => {})
        : Promise.resolve({ target, offer: x.price }),
    );
    const read = x.preview.read();
    await vi.advanceTimersByTimeAsync(4000);
    const feed = await read;
    expect(feed.entries).toHaveLength(2);
    expect(feed.entries[0]!.mine.seatOffer).toBeUndefined();
    expect(command(feed.entries[0]!, 'apply', before)).toBeUndefined();
    expect(command(feed.entries[1]!, 'apply', before)?.offer?.acceptedAmountMinor).toBe(2123);
    expect(x.prices).toHaveBeenCalledTimes(2);
    expect(x.writes()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});
it('does not post or retry when the confirmation price times out and arrives late', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const x = invited();
    const action = command((await x.preview.read()).entries[0]!, 'acceptInvite', before)!;
    let finish = () => {};
    x.prices.mockImplementationOnce(
      (target) =>
        new Promise((resolve) => {
          finish = () => resolve({ target, offer: x.price });
        }),
    );
    const denied = expect(x.preview.send(action)).rejects.toThrow('OPEN_GAME_SNAPSHOT_UNAVAILABLE');
    await vi.advanceTimersByTimeAsync(4000);
    await denied;
    finish();
    await vi.advanceTimersByTimeAsync(8000);
    expect(x.prices).toHaveBeenCalledTimes(2);
    expect(x.writes()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

function journalCase(intent: 'apply' | 'acceptInvite' = 'acceptInvite') {
  const x = intent === 'apply' ? withDirectory() : invited();
  const scope = () => ({
    access: { ...x.ctx.access },
    gameId: x.r.gameId,
    stationId: x.r.stationId,
  });
  const operationKey = x.ctx.keys[intent]!;
  const read = vi.fn<SeatJournal['read']>(() => Promise.resolve({ ...scope(), state: 'clear' }));
  const reserve = vi.fn<SeatJournal['reserve']>(() =>
    Promise.resolve({ ...scope(), operationKey, state: 'inserted' }),
  );
  x.host.seatJournal = { read, reserve };
  const reload = () => createOpenGamePreview(x.host);
  const preview = reload();
  const receipt = () => ({
    ...scope(),
    state: 'recorded' as const,
    operationKey,
    orderId: id(66),
    receiptId: id(67),
    amountMinor: 2123,
    expectedVersion: 4,
    seat: 3,
    ...(intent === 'acceptInvite' ? { applicationId: id(55) } : {}),
  });
  const record = () => {
    x.ctx.rosterVersion = x.index.games[0]!.rosterVersion = ++x.r.rosterVersion;
    x.r.seats[2]!.state = 'pending';
    x.r.myApplication = { applicationId: id(55), applicationVersion: 4, seat: 3, state: 'pending' };
    x.r.myOrders = [
      {
        orderId: id(66),
        orderVersion: 1,
        kind: 'seat',
        currency: 'RUB',
        paymentStatus: 'pending',
        seats: [3],
        amountMinor: 2123,
        documentIds: [],
      },
    ];
    read.mockImplementation(() => Promise.resolve(receipt()));
  };
  return { ...x, preview, read, reserve, scope, operationKey, reload, record, receipt };
}

function closedInvitation(paymentStatus: 'declined' | 'refunded') {
  const x = journalCase();
  x.record();
  // D07 retains the personal order but omits expired/left applications.
  delete x.r.myApplication;
  const order = x.r.myOrders[0]!;
  order.paymentStatus = paymentStatus;
  order.orderVersion = paymentStatus === 'declined' ? 2 : 4;
  order.documentIds = paymentStatus === 'declined' ? [] : [id(80), id(81)];
  x.ctx.rosterVersion = x.index.games[0]!.rosterVersion = x.r.rosterVersion = 9;
  x.r.seats[2]!.state = paymentStatus === 'declined' ? 'available' : 'paid';
  x.ctx.keys = { acceptInvite: id(90), apply: id(91), queue: id(92), leave: id(93) };
  return x;
}

it.each(['declined', 'refunded'] as const)(
  'restores a closed invitation as history after %s without claiming the seat or resending',
  async (paymentStatus) => {
    const x = closedInvitation(paymentStatus);
    const next = x.reload();
    const game = (await next.read()).entries[0]!;
    expect(game.mine.seatRecorded).toBe(true);
    expect(game.mine.seatPending).toBeUndefined();
    expect(game.mine.myApplication).toBeUndefined();
    expect(game.mine.myOrder).toBeUndefined();
    for (const action of ['apply', 'queue', 'leave', 'acceptInvite', 'pay'] as const)
      expect(command(game, action, before)).toBeUndefined();
    render(<OpenGamesPage preview={next} returning />);
    await screen.findByText('Приглашение закрыто. Вы не участвуете в игре.');
    expect(
      screen.getByText(paymentStatus === 'declined' ? 'Оплата не прошла' : 'Деньги возвращены'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Сверяем заявку/)).toBeNull();
    expect(screen.queryByText('Вы')).toBeNull();
    const article = screen.getByRole('article');
    expect(within(article).getByRole('region', { name: 'Заказ за место №3' })).toBeInTheDocument();
    expect(within(article).queryByRole('button')).toBeNull();
    expect(within(article).getByText('Заказ № ' + id(66))).toBeInTheDocument();
    expect(
      within(article).getByText('Заказ и чеки · ' + (paymentStatus === 'declined' ? 0 : 2)),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }));
    await screen.findByText('Приглашение закрыто. Вы не участвуете в игре.');
    expect(x.reserve).not.toHaveBeenCalled();
    expect(x.prices).not.toHaveBeenCalled();
    expect(x.writes()).toHaveLength(0);
  },
);

it.each([
  'unknown',
  'user',
  'station',
  'grant',
  'game',
  'order',
  'amount',
  'key',
  'receipt',
  'application',
  'version',
  'activeInvite',
  'differentApplication',
  'pendingApplication',
  'seat',
  'multiple',
  'partial',
  'captured',
  'pending',
  'unknownPayment',
] as const)('leaves a closed invitation under review for %s', async (field) => {
  const x = closedInvitation('refunded');
  const receipt = x.receipt();
  const order = x.r.myOrders[0]!;
  if (field === 'user') receipt.access.userId = id(87);
  if (field === 'grant') receipt.access.grantId = id(87);
  if (field === 'game') receipt.gameId = id(87);
  if (field === 'station') receipt.stationId = id(87);
  if (field === 'order') receipt.orderId = id(87);
  if (field === 'amount') receipt.amountMinor++;
  if (field === 'key') receipt.operationKey = '';
  if (field === 'receipt') receipt.receiptId = receipt.orderId;
  if (field === 'application') receipt.applicationId = receipt.orderId;
  if (field === 'version') receipt.expectedVersion = x.r.rosterVersion;
  if (field === 'seat') receipt.seat = 2;
  if (field === 'multiple') x.r.myOrders.push({ ...order, orderId: id(87), documentIds: [] });
  if (field === 'partial') order.paymentStatus = 'partially_refunded';
  if (field === 'captured') order.paymentStatus = 'captured';
  if (field === 'pending') order.paymentStatus = 'pending';
  if (field === 'unknownPayment') order.paymentStatus = 'unknown';
  if (field === 'activeInvite' || field === 'differentApplication') {
    x.r.myApplication = {
      applicationId: field === 'activeInvite' ? id(55) : id(87),
      applicationVersion: 3,
      seat: 3,
      state: 'invited',
      expiresAt: stamp(-16),
    };
    x.r.seats[2]!.state = 'invited';
  }
  if (field === 'pendingApplication') {
    x.r.myApplication = { applicationId: id(55), applicationVersion: 4, seat: 3, state: 'pending' };
    x.r.seats[2]!.state = 'pending';
  }
  x.read.mockResolvedValue(
    field === 'unknown'
      ? { ...x.scope(), operationKey: x.operationKey, state: 'unknown' }
      : receipt,
  );
  const game = (await x.preview.read()).entries[0]!;
  expect(game.mine.seatPending).toBe(true);
  expect(game.mine.seatRecorded).toBeUndefined();
  expect(game.mine.closedInvitation).toBeUndefined();
  expect(command(game, 'acceptInvite', before)).toBeUndefined();
  expect(command(game, 'apply', before)).toBeUndefined();
  expect(x.prices).not.toHaveBeenCalled();
  expect(x.reserve).not.toHaveBeenCalled();
  expect(x.writes()).toHaveLength(0);
});

it.each(['declined', 'refunded'] as const)(
  'hides the organizer top-up timer for a closed invitation after %s',
  async (paymentStatus) => {
    const x = closedInvitation(paymentStatus);
    x.r.status = 'topup';
    x.ctx.freshUntil = x.index.freshUntil = stamp(5);
    vi.mocked(Date.now).mockReturnValue(close);
    render(<OpenGamesPage preview={x.preview} returning />);
    await screen.findByText(/Приглашение закрыто/);
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.queryByText(/До конца предложения/)).toBeNull();
    expect(within(screen.getByRole('article')).queryByRole('button')).toBeNull();
    expect(x.writes()).toHaveLength(0);
  },
);

it('keeps an uncertain refund read-only until the verified receipt arrives and hides it on revocation', async () => {
  const x = closedInvitation('refunded');
  x.read.mockResolvedValueOnce({ ...x.scope(), state: 'unknown', operationKey: x.operationKey });
  render(<OpenGamesPage preview={x.preview} returning />);
  await screen.findByText(/Сверяем заявку/);
  expect(screen.queryByText('Деньги возвращены')).toBeNull();
  expect(screen.queryByText(/Приглашение закрыто/)).toBeNull();
  act(() => x.notify());
  await screen.findByText(/Приглашение закрыто/);
  expect(screen.getByText('Деньги возвращены')).toBeInTheDocument();
  x.host.active = () => null;
  act(() => x.notify());
  await screen.findByText(/Не удалось проверить доступ/);
  expect(screen.queryByRole('article')).toBeNull();
  expect(x.writes()).toHaveLength(0);
});

it.each(['apply', 'acceptInvite'] as const)(
  'restores %s after lost response and login with only a bound receipt and the current original order',
  async (intent) => {
    const x = journalCase(intent);
    const action = command((await x.preview.read()).entries[0]!, intent, before)!;
    x.reserve.mockImplementationOnce((input) => {
      expect(x.writes()).toHaveLength(0);
      x.read.mockImplementation(() =>
        Promise.resolve({ ...x.scope(), state: 'unknown', operationKey: input.operationKey }),
      );
      return Promise.resolve({ ...x.scope(), state: 'inserted', operationKey: input.operationKey });
    });
    x.request.mockResolvedValueOnce(x.r).mockRejectedValueOnce(Error('lost'));
    await expect(x.preview.send(action)).rejects.toThrow('lost');
    expect(x.reserve).toHaveBeenCalledWith({
      ...x.scope(),
      operationKey: x.operationKey,
      intent,
      expectedVersion: 4,
      seat: 3,
      amountMinor: 2123,
      quoteId: id(52),
      termsVersion: 2,
      priceVersion: 1,
      receiptContactId: id(5),
      ...(intent === 'acceptInvite' ? { applicationId: id(55), applicationVersion: 3 } : {}),
    });
    expect(x.writes()[0]![1]?.idempotencyKey).toBe(x.operationKey);
    const renewed = { ...access, grantId: id(57) };
    x.ctx.access = x.index.access = renewed;
    x.ctx.keys[intent] = id(58);
    x.host.active = () => renewed;
    const next = x.reload();
    const locked = (await next.read()).entries[0]!;
    expect(locked.mine.seatPending).toBe(true);
    expect(locked.mine.seatOffer).toBeUndefined();
    expect(command(locked, intent, before)).toBeUndefined();
    x.read.mockResolvedValueOnce({ ...x.scope(), state: 'clear' });
    expect((await next.read()).entries[0]!.mine.seatPending).toBe(true);
    x.record();
    x.read.mockResolvedValueOnce({ ...x.receipt(), operationKey: id(60) });
    expect((await next.read()).entries[0]!.mine.seatPending).toBe(true);
    const restored = (await next.read()).entries[0]!;
    expect(restored.mine.seatRecorded).toBe(true);
    expect(restored.mine.myOrders?.[0]?.orderId).toBe(id(66));
    expect(command(restored, intent, before)).toBeUndefined();
    expect(x.prices).toHaveBeenCalledTimes(2);
    expect(x.writes()).toHaveLength(1);
    expect(x.reserve).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(0);
  },
);

it.each([
  'access',
  'station',
  'game',
  'order',
  'receipt',
  'key',
  'application',
  'amount',
  'seat',
  'version',
  'unavailable',
] as const)('cannot confirm a lost invitation from an unbound %s', async (field) => {
  const x = journalCase();
  x.record();
  const bad = x.receipt();
  if (field === 'access') bad.access.userId = id(77);
  if (field === 'station') bad.stationId = id(77);
  if (field === 'game') bad.gameId = id(77);
  if (field === 'order') bad.orderId = id(77);
  if (field === 'receipt') bad.receiptId = bad.operationKey;
  if (field === 'key') bad.operationKey = '';
  if (field === 'application') bad.applicationId = id(77);
  if (field === 'amount') bad.amountMinor++;
  if (field === 'seat') bad.seat = 2;
  if (field === 'version') bad.expectedVersion++;
  if (field === 'unavailable') x.read.mockRejectedValueOnce(Error('offline'));
  else x.read.mockResolvedValueOnce(bad);
  const game = (await x.preview.read()).entries[0]!;
  expect(game.mine.seatRecorded).toBeUndefined();
  expect(game.mine.seatPending).toBe(true);
  expect(game.mine.myOrders?.[0]?.orderId).toBe(id(66));
  expect(x.reserve).not.toHaveBeenCalled();
  expect(x.writes()).toHaveLength(0);
});

it.each([
  'actor',
  'grant',
  'tenant',
  'game',
  'station',
  'key',
  'existing',
  'lost',
  'priceExpired',
  'revoked',
  'notice',
] as const)('withholds the seat command on %s at the intent boundary', async (field) => {
  const x = journalCase();
  const stop = x.preview.subscribe(() => {});
  const action = command((await x.preview.read()).entries[0]!, 'acceptInvite', before)!;
  x.reserve.mockImplementationOnce(() => {
    const scope = x.scope();
    if (field === 'actor') scope.access.userId = id(69);
    if (field === 'grant') scope.access.grantId = id(69);
    if (field === 'tenant') scope.access.tenantId = id(69);
    if (field === 'game') scope.gameId = id(69);
    if (field === 'station') scope.stationId = id(69);
    if (field === 'lost') throw Error('lost');
    if (field === 'priceExpired')
      vi.mocked(Date.now).mockReturnValue(Date.parse(x.price.expiresAt));
    if (field === 'revoked') x.host.active = () => null;
    if (field === 'notice') x.notify();
    return Promise.resolve({
      ...scope,
      operationKey: field === 'key' ? id(69) : x.operationKey,
      state: field === 'existing' ? 'existing' : 'inserted',
    });
  });
  await expect(x.preview.send(action)).rejects.toThrow();
  await expect(x.preview.send(action)).rejects.toThrow();
  expect(x.writes()).toHaveLength(0);
  expect(x.reserve).toHaveBeenCalledOnce();
  stop();
});

it('only the atomic journal winner can dispatch across tabs', async () => {
  const x = journalCase('apply');
  let permits = 0;
  x.reserve.mockImplementation(({ operationKey }) =>
    Promise.resolve({
      ...x.scope(),
      operationKey,
      state: ++permits === 1 ? 'inserted' : 'existing',
    }),
  );
  const other = x.reload();
  const prepared = await Promise.all([x.preview.read(), other.read()]);
  const sends = await Promise.allSettled(
    [x.preview, other].map((p, i) => p.send(command(prepared[i]!.entries[0]!, 'apply', before)!)),
  );
  expect(sends.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(x.reserve).toHaveBeenCalledTimes(2);
  expect(x.writes()).toHaveLength(1);
});

it.each(['winner', 'otherGrant', 'otherGame', 'otherStation', 'contradictory'] as const)(
  'only follows an existing competing key on a bound reservation reply (%s)',
  async (mode) => {
    const x = journalCase('apply');
    const act = command((await x.preview.read()).entries[0]!, 'apply', before)!;
    const winner = id(83);
    const existing = { ...x.scope(), operationKey: winner, state: 'existing' as const };
    if (mode === 'otherGrant') existing.access.grantId = id(84);
    if (mode === 'otherGame') existing.gameId = id(84);
    if (mode === 'otherStation') existing.stationId = id(84);
    if (mode === 'contradictory') Object.assign(existing, { inserted: true });
    x.reserve.mockResolvedValueOnce(existing);
    await expect(x.preview.send(act)).rejects.toThrow();
    x.read.mockResolvedValueOnce({ ...x.scope(), operationKey: winner, state: 'unknown' });
    expect((await x.preview.read()).entries[0]!.mine.seatPending).toBe(true);
    x.record();
    x.read.mockResolvedValueOnce({ ...x.receipt(), operationKey: winner });
    const restored = (await x.preview.read()).entries[0]!.mine;
    if (mode === 'winner') expect(restored.seatRecorded).toBe(true);
    else expect(restored.seatPending).toBe(true);
    expect(x.reserve).toHaveBeenCalledOnce();
    expect(x.writes()).toHaveLength(0);
  },
);

it('checks the journal again before reserving and never falls back to a replaced journal', async () => {
  const x = journalCase();
  const act = command((await x.preview.read()).entries[0]!, 'acceptInvite', before)!;
  x.read.mockResolvedValueOnce({ ...x.scope(), state: 'unknown', operationKey: x.operationKey });
  await expect(x.preview.send(act)).rejects.toThrow();
  delete x.host.seatJournal;
  await expect(x.preview.read()).rejects.toThrow();
  expect(x.writes()).toHaveLength(0);
  expect(x.reserve).not.toHaveBeenCalled();
});

it('an unavailable journal cannot dispatch even if a permit arrives after its deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const x = journalCase('apply');
    x.read.mockImplementationOnce(() => new Promise(() => {}));
    const read = x.preview.read();
    await vi.advanceTimersByTimeAsync(4000);
    expect((await read).entries[0]!.mine.seatPending).toBe(true);
    const act = command((await x.preview.read()).entries[0]!, 'apply', before)!;
    let resume!: () => void;
    x.reserve.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = () => resolve({ ...x.scope(), operationKey: x.operationKey, state: 'inserted' });
        }),
    );
    const pending = expect(x.preview.send(act)).rejects.toThrow('OPEN_GAME_SNAPSHOT_UNAVAILABLE');
    await vi.advanceTimersByTimeAsync(4000);
    await pending;
    resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(x.writes()).toHaveLength(0);
    expect(x.reserve).toHaveBeenCalledOnce();
    expect((await x.preview.read()).entries[0]!.mine.seatPending).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

function noticeCase(status: 'declined' | 'refunded' = 'refunded') {
  const x = closedInvitation(status);
  type Source = NonNullable<SeatJournal['notices']>;
  const event = { noticeId: id(100) };
  const target = {
    ...event,
    ...x.scope(),
    orderId: id(66),
    applicationId: id(55),
    issuedAt: stamp(-25),
    expiresAt: stamp(-16),
  };
  const resolve = vi.fn<Source['resolve']>(() => Promise.resolve(target));
  let emit: (event: unknown) => void = () => {};
  const stop = vi.fn();
  const subscribe = vi.fn<Source['subscribe']>((listener) => {
    emit = listener;
    return stop;
  });
  x.host.seatJournal!.notices = { resolve, subscribe };
  const preview = x.reload();
  const details = structuredClone(x.r.myOrders[0]!);
  x.request.mockImplementation((path) =>
    Promise.resolve(String(path).includes('/orders/') ? details : x.r),
  );
  function noWrite() {
    expect(x.reserve).not.toHaveBeenCalled();
    expect(x.prices).not.toHaveBeenCalled();
    expect(x.writes()).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
  }
  return {
    ...x,
    preview,
    details,
    event,
    target,
    resolve,
    subscribe,
    emit: (value: unknown = event) => emit(value),
    stop,
    noWrite,
  };
}

it.each(['declined', 'refunded'] as const)(
  'opens only the exact original order after a delayed %s update',
  async (status) => {
    const x = noticeCase(status);
    render(<OpenGamesPage preview={x.preview} />);
    await screen.findByRole('article');
    act(() => {
      x.emit({ ...x.event, status: 'captured' });
      x.emit({ ...x.event, href: 'invalid' });
      x.emit('broken');
    });
    expect(x.resolve).not.toHaveBeenCalled();
    act(() => {
      x.emit();
      x.emit();
    });
    const button = await screen.findByRole('button', { name: 'Открыть заказ' });
    expect(x.resolve).toHaveBeenCalledTimes(1);
    expect(x.request).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    const title = await screen.findByRole('heading', { name: 'Заказ по приглашению' });
    await waitFor(() => expect(title).toHaveFocus());
    const pane = screen.getByRole('region', { name: 'Исходный заказ' });
    expect(within(pane).getByText('Заказ № ' + id(66))).toBeVisible();
    expect(
      within(pane).getByText(status === 'declined' ? 'Платёж отклонён' : 'Возвращено полностью'),
    ).toBeVisible();
    expect(within(pane).queryByRole('article')).toBeNull();
    expect(within(pane).queryByRole('link')).toBeNull();
    expect(within(pane).getAllByRole('button')).toHaveLength(1);
    expect(x.resolve).toHaveBeenCalledTimes(3);
    expect(x.request.mock.calls.at(-1)?.[0]).toBe(
      '/game-sales/open-games/' + x.r.gameId + '/orders/' + id(66),
    );
    fireEvent.click(screen.getByRole('button', { name: 'К списку игр' }));
    await screen.findByRole('article');
    act(() => x.emit());
    expect(screen.queryByText('Открыть заказ')).toBeNull();
    expect(x.resolve).toHaveBeenCalledTimes(3);
    await expect(x.preview.openOrderNotice!(x.event)).rejects.toThrow();
    x.noWrite();
  },
);

it('dismisses the hint once without opening an order, ignores duplicates and obsolete callbacks', async () => {
  const x = noticeCase();
  const page = render(<OpenGamesPage preview={x.preview} />);
  await screen.findByRole('article');
  act(() => x.emit());
  fireEvent.click(await screen.findByRole('button', { name: 'Закрыть уведомление' }));
  act(() => x.emit());
  expect(screen.queryByText('Открыть заказ')).toBeNull();
  page.unmount();
  x.emit({ noticeId: id(101) });
  expect(x.stop).toHaveBeenCalledOnce();
  expect(x.resolve).toHaveBeenCalledTimes(1);
  expect(x.request).toHaveBeenCalledTimes(1);
  x.noWrite();
});
it.each([
  'tenant',
  'user',
  'grant',
  'station',
  'game',
  'order',
  'application',
  'early',
  'expired',
  'receipt',
  'unknown',
  'partial',
  'pending',
  'missing',
  'amount',
  'document',
  'version',
  'status',
  'other context',
  'command key',
  'revoked after detail',
] as const)('does not reveal a notice result on %s', async (fault) => {
  const x = noticeCase();
  if (fault === 'tenant') x.target.access.tenantId = id(222);
  if (fault === 'user') x.target.access.userId = id(222);
  if (fault === 'grant') x.target.access.grantId = id(222);
  if (fault === 'station') x.target.stationId = id(222);
  if (fault === 'game') x.target.gameId = id(222);
  if (fault === 'order') x.target.orderId = id(222);
  if (fault === 'application') x.target.applicationId = id(222);
  if (fault === 'early') x.target.issuedAt = stamp(-15);
  if (fault === 'expired') x.target.expiresAt = stamp(-20);
  if (fault === 'receipt') x.read.mockResolvedValueOnce({ ...x.receipt(), orderId: id(223) });
  if (fault === 'unknown')
    x.read.mockResolvedValueOnce({ ...x.scope(), state: 'unknown', operationKey: x.operationKey });
  if (fault === 'partial') x.r.myOrders[0]!.paymentStatus = 'partially_refunded';
  if (fault === 'pending') x.r.myOrders[0]!.paymentStatus = 'pending';
  if (fault === 'missing') x.index.games = [];
  if (fault === 'amount') x.details.amountMinor++;
  if (fault === 'document') x.details.documentIds.pop();
  if (fault === 'version') x.details.orderVersion++;
  if (fault === 'status') x.details.paymentStatus = 'declined';
  if (fault === 'other context') x.ctx.access.grantId = id(44);
  if (fault === 'command key') x.target.noticeId = x.event.noticeId = x.operationKey;
  if (fault === 'revoked after detail')
    x.resolve.mockResolvedValueOnce(x.target).mockResolvedValueOnce(null);
  await expect(x.preview.openOrderNotice!(x.event)).rejects.toThrow('OPEN_GAME_NOTICE_UNAVAILABLE');
  x.noWrite();
});
it.each([
  'switch',
  'invalidation',
  'timeout',
  'expired',
  'updated target',
  'removed from day',
  'changed roster',
  'source replaced',
] as const)('discards interrupted order reads on %s and does not retry', async (change) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const x = noticeCase(),
      stop = x.preview.subscribe(() => {});
    let resume = () => {};
    x.request.mockResolvedValueOnce(x.r).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = () => resolve(x.details);
        }),
    );
    const rejected = expect(x.preview.openOrderNotice!(x.event)).rejects.toThrow(
      'OPEN_GAME_NOTICE_UNAVAILABLE',
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(x.request).toHaveBeenCalledTimes(2);
    if (change === 'switch') x.host.active = () => ({ ...access, userId: id(202) });
    if (change === 'invalidation') x.notify();
    if (change === 'timeout') await vi.advanceTimersByTimeAsync(4000);
    if (change === 'expired') vi.mocked(Date.now).mockReturnValue(Date.parse(x.target.expiresAt));
    if (change === 'updated target') x.target.applicationId = id(202);
    if (change === 'removed from day') x.index.games = [];
    if (change === 'changed roster') x.index.games[0]!.rosterVersion++;
    if (change === 'source replaced')
      x.host.seatJournal!.notices = { ...x.host.seatJournal!.notices! };
    resume();
    await rejected;
    await vi.advanceTimersByTimeAsync(5000);
    expect(x.request).toHaveBeenCalledTimes(2);
    expect(x.resolve).toHaveBeenCalledTimes(change === 'updated target' ? 2 : 1);
    x.noWrite();
    stop();
  } finally {
    vi.useRealTimers();
  }
});
it('keeps ordinary reads available when the optional notice subscription fails', async () => {
  const x = noticeCase();
  x.subscribe.mockImplementation(() => {
    throw Error('offline');
  });
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByRole('article');
  expect(screen.queryByText('Открыть заказ')).toBeNull();
  x.noWrite();
});

it.each([
  'thrown grant',
  'revoked grant',
  'another user',
  'replaced journal',
  'replaced source',
  'replaced resolver',
  'deadline',
] as const)('removes previously opened receipts on %s', async (fault) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const x = noticeCase();
    render(<OpenGamesPage preview={x.preview} />);
    await screen.findByRole('article');
    act(() => x.emit());
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть заказ' }));
    await screen.findByText('Документ № ' + id(80));
    if (fault === 'thrown grant')
      x.host.active = () => {
        throw Error('offline');
      };
    if (fault === 'revoked grant') x.host.active = () => null;
    if (fault === 'another user') x.host.active = () => ({ ...access, userId: id(72) });
    if (fault === 'replaced journal') x.host.seatJournal = { ...x.host.seatJournal! };
    if (fault === 'replaced source')
      x.host.seatJournal!.notices = { ...x.host.seatJournal!.notices! };
    if (fault === 'replaced resolver')
      x.host.seatJournal!.notices!.resolve = () => Promise.resolve(null);
    if (fault === 'deadline') vi.mocked(Date.now).mockReturnValue(Date.parse(x.target.expiresAt));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByText(/Документ №/)).toBeNull();
    expect(screen.queryByText(/Заказ №/)).toBeNull();
    expect(screen.getByText(/Не удалось подтвердить исходный заказ/)).toBeInTheDocument();
    x.noWrite();
  } finally {
    vi.useRealTimers();
  }
});
it('finishes the first order when the same delivery is assigned another ID mid-read', async () => {
  const x = noticeCase();
  x.resolve.mockImplementation((noticeId) => Promise.resolve({ ...x.target, noticeId }));
  let finish = () => {};
  x.request
    .mockResolvedValueOnce(x.r)
    .mockResolvedValueOnce(x.r)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(x.details);
        }),
    );
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByRole('article');
  act(() => x.emit());
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть заказ' }));
  await waitFor(() => expect(x.request).toHaveBeenCalledTimes(3));
  act(() => x.emit({ noticeId: id(202) }));
  await waitFor(() => expect(x.resolve).toHaveBeenCalledTimes(3));
  finish();
  expect(await screen.findByText('Заказ № ' + id(66))).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'К списку игр' }));
  await screen.findByRole('article');
  act(() => x.emit({ noticeId: id(202) }));
  expect(screen.queryByText('Открыть заказ')).toBeNull();
  expect(x.request.mock.calls.filter(([url]) => String(url).includes('/orders/'))).toHaveLength(1);
  x.noWrite();
});

function deliveryCase(status: 'declined' | 'refunded' = 'refunded') {
  const x = noticeCase(status);
  const scope = { access: { ...x.ctx.access }, stationId: x.r.stationId, day: '2030-01-16' };
  const current = vi.fn<() => typeof scope | null>(() => scope);
  const roster = vi.fn(() => Promise.resolve(x.r));
  const source = {
    environment: 'test' as const,
    current,
    directory: x.directory,
    roster,
    read: x.read,
  };
  const delivery = createTestOrderDelivery(source);
  x.host.seatJournal!.notices = delivery.notices;
  const preview = x.reload();
  const invitation = {
    gameId: x.r.gameId,
    orderId: x.target.orderId,
    applicationId: x.target.applicationId,
  };
  const publish = () => delivery.publish(invitation);
  return { ...x, scope, current, roster, source, delivery, preview, invitation, publish };
}

it.each(['declined', 'refunded'] as const)(
  'delivers only one opaque id to the real %s preview with a read-only sender',
  async (status) => {
    const x = deliveryCase(status);
    const hints = vi.fn<(event: OrderNotice) => void>();
    expect(await x.publish()).toBe(false); // no recipient attached yet
    const stop = x.preview.subscribeOrderNotices!(hints);
    expect(await Promise.all([x.publish(), x.publish()])).toEqual([true, false]);
    await waitFor(() => expect(hints).toHaveBeenCalledOnce());
    const message = hints.mock.calls[0]![0];
    expect(Object.keys(message)).toEqual(['noticeId']);
    expect(message.noticeId).toMatch(/^[a-f0-9-]{36}$/);
    const { noticeId } = message;
    expect(await x.delivery.notices.resolve(id(77))).toBeNull();
    const original = await x.preview.openOrderNotice!(message);
    expect(original.order.paymentStatus).toBe(status);
    expect(original.order.orderId).toBe(x.invitation.orderId);
    expect(await x.preview.recheckOrderNotice!()).toBe(true);
    expect(await x.publish()).toBe(false);
    await expect(x.preview.openOrderNotice!(message)).rejects.toThrow();
    expect(x.request.mock.calls.filter(([url]) => String(url).includes('/orders/'))).toHaveLength(
      1,
    );
    stop();
    expect(await x.delivery.notices.resolve(noticeId)).toBeNull();
    expect(await x.preview.recheckOrderNotice!()).toBe(false);
    x.noWrite();
  },
);

it.each([
  'day',
  'midnight',
  'tenant',
  'user',
  'station',
  'grant',
  'roster',
  'receipt',
  'unknown',
  'missing',
  'amount',
  'order',
  'application',
  'unsettled',
  'duplicate',
  'disconnected',
  'failed source',
  'foreign directory',
] as const)('never delivers a hint with %s evidence', async (fault) => {
  const x = deliveryCase();
  const hints = vi.fn();
  const stop = x.delivery.notices.subscribe(hints);
  if (fault === 'day') x.scope.day = '2030-01-17';
  if (fault === 'midnight') x.r.startsAt = '2030-01-16T21:00:00.000Z';
  if (fault === 'tenant') x.scope.access.tenantId = id(77);
  if (fault === 'user') x.scope.access.userId = id(77);
  if (fault === 'station') x.scope.stationId = id(77);
  if (fault === 'grant') x.scope.access.grantId = id(77);
  if (fault === 'roster') x.index.games[0]!.rosterVersion++;
  if (fault === 'receipt') x.read.mockResolvedValueOnce({ ...x.receipt(), orderId: id(77) });
  if (fault === 'unknown')
    x.read.mockResolvedValueOnce({
      ...x.scope,
      gameId: x.r.gameId,
      state: 'unknown',
      operationKey: x.operationKey,
    });
  if (fault === 'missing') x.index.games.length = 0;
  if (fault === 'amount') x.r.myOrders[0]!.amountMinor++;
  if (fault === 'order') x.invitation.orderId = id(77);
  if (fault === 'application') x.invitation.applicationId = id(77);
  if (fault === 'unsettled') x.r.myOrders[0]!.paymentStatus = 'unknown';
  if (fault === 'duplicate') x.index.games.push({ ...x.index.games[0]! });
  if (fault === 'disconnected') x.delivery.dispose();
  if (fault === 'failed source') x.read.mockRejectedValueOnce(Error('lost'));
  if (fault === 'foreign directory') x.index.access = { ...access, userId: id(77) };
  expect(await x.publish()).toBe(false);
  expect(hints).not.toHaveBeenCalled();
  stop();
  x.noWrite();
});

it('clears sender state on expiry and never reuses a detached subscriber', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const x = deliveryCase();
    const old = vi.fn(),
      live = vi.fn();
    x.delivery.notices.subscribe(old)();
    const stop = x.delivery.notices.subscribe(live);
    expect(await x.publish()).toBe(true);
    expect(old).not.toHaveBeenCalled();
    expect(live).toHaveBeenCalledOnce();
    const message = live.mock.calls[0]![0] as OrderNotice;
    expect(Object.keys(message)).toEqual(['noticeId']);
    expect(await x.delivery.notices.resolve(message.noticeId)).toMatchObject(x.invitation);
    await vi.advanceTimersByTimeAsync(30000);
    expect(await x.delivery.notices.resolve(message.noticeId)).toBeNull();
    expect(await x.publish()).toBe(false);
    stop();
    x.noWrite();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['stalled', 'detached', 'revoked', 'new day'] as const)(
  'discards an in-flight %s delivery without a late callback',
  async (fault) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const x = deliveryCase();
      const hints = vi.fn();
      const stop = x.delivery.notices.subscribe(hints);
      let finish!: () => void;
      x.directory.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(x.index);
          }),
      );
      const sent = x.publish();
      if (fault === 'stalled') await vi.advanceTimersByTimeAsync(4000);
      if (fault === 'detached') stop();
      if (fault === 'revoked') x.current.mockReturnValue(null);
      if (fault === 'new day') x.scope.day = '2030-01-17';
      finish();
      expect(await sent).toBe(false);
      await vi.advanceTimersByTimeAsync(5);
      expect(hints).not.toHaveBeenCalled();
      expect(x.roster).not.toHaveBeenCalled();
      expect(x.read).not.toHaveBeenCalled();
      stop();
      x.noWrite();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  'version',
  'missing',
  'new day',
  'journal',
  'different receipt',
  'order version',
  'revoked',
  'directory error',
] as const)(
  'hides the opened receipt on silent %s drift without another order request',
  async (fault) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const x = deliveryCase();
      render(<OpenGamesPage preview={x.preview} />);
      await screen.findByRole('article');
      await act(async () => {
        expect(await x.publish()).toBe(true);
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Открыть заказ' }));
      await screen.findByText('Документ № ' + id(80));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByText('Документ № ' + id(80))).toBeVisible();
      if (fault === 'version') x.index.games[0]!.rosterVersion++;
      if (fault === 'missing') x.index.games.length = 0;
      if (fault === 'new day') x.scope.day = '2030-01-17';
      if (fault === 'journal') x.read.mockRejectedValueOnce(Error('lost'));
      if (fault === 'different receipt')
        x.read.mockResolvedValueOnce({ ...x.receipt(), receiptId: id(77) });
      if (fault === 'order version') x.r.myOrders[0]!.orderVersion++;
      if (fault === 'revoked') x.current.mockReturnValue(null);
      if (fault === 'directory error') x.directory.mockRejectedValueOnce(Error('lost'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull();
      expect(screen.getByText(/Не удалось подтвердить исходный заказ/)).toBeVisible();
      expect(x.preview.orderNoticeActive!()).toBeNull();
      expect(x.request.mock.calls.filter(([url]) => String(url).includes('/orders/'))).toHaveLength(
        1,
      );
      x.noWrite();
    } finally {
      vi.useRealTimers();
    }
  },
);

it('does not continue a stale asynchronous day check after its timeout', async () => {
  const x = deliveryCase();
  const callback = vi.fn<(event: OrderNotice) => void>();
  const stop = x.preview.subscribeOrderNotices!(callback);
  expect(await x.publish()).toBe(true);
  await waitFor(() => expect(callback).toHaveBeenCalledOnce());
  await x.preview.openOrderNotice!(callback.mock.calls[0]![0]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let finish!: () => void;
    const before = x.roster.mock.calls.length;
    x.directory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(x.index);
        }),
    );
    const pending = x.preview.recheckOrderNotice!();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await pending).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(x.roster).toHaveBeenCalledTimes(before);
    expect(x.preview.orderNoticeActive!()).toBeNull();
    x.noWrite();
  } finally {
    stop();
    vi.useRealTimers();
  }
});

function sharedDelivery() {
  const x = deliveryCase();
  const sender = x.delivery.notices;
  const receivers = new Set<(message: unknown) => void>();
  function deliver(message: unknown) {
    for (const receive of receivers) receive(structuredClone(message));
  }
  const stop = sender.subscribe(deliver);
  const claim = vi.fn(sender.claim);
  x.host.seatJournal!.notices = {
    subscribe(fn) {
      receivers.add(fn);
      return () => receivers.delete(fn);
    },
    resolve: sender.resolve,
    claim,
  };
  function tab() {
    const preview = x.reload();
    const hints = vi.fn<(event: OrderNotice) => void>();
    const detach = preview.subscribeOrderNotices!(hints);
    return { hints, preview, detach };
  }
  return { ...x, stop, claim, tab, sender, deliver };
}

it('shares a single opening across two previews even when the signal is replayed after reload', async () => {
  const x = sharedDelivery();
  try {
    const a = x.tab(),
      b = x.tab();
    expect(await x.publish()).toBe(true);
    await waitFor(() => expect(b.hints).toHaveBeenCalledOnce());
    const notice = a.hints.mock.calls[0]![0];
    expect(b.hints.mock.calls[0]![0]).toEqual(notice);
    expect(await x.sender.claim!(id(222))).toBeNull();
    await expect(x.reload().openOrderNotice!(notice)).rejects.toThrow();
    expect(x.claim).not.toHaveBeenCalled();
    const results = await Promise.allSettled(
      [a, b].map(({ preview }) => preview.openOrderNotice!(notice)),
    );
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(x.claim).toHaveBeenCalledTimes(2);
    const winner = results[0]!.status === 'fulfilled' ? a : b;
    expect(await winner.preview.recheckOrderNotice!()).toBe(true);
    const fresh = x.tab();
    x.deliver(notice);
    await waitFor(() => expect(fresh.hints).toHaveBeenCalledOnce());
    await expect(fresh.preview.openOrderNotice!(fresh.hints.mock.calls[0]![0])).rejects.toThrow();
    expect(x.claim).toHaveBeenCalledTimes(3);
    fresh.detach();
    expect(await x.sender.claim!(notice.noticeId)).toBeNull();
    expect(x.request.mock.calls.filter(([url]) => String(url).includes('/orders/'))).toHaveLength(
      1,
    );
    a.detach();
    b.detach();
    x.noWrite();
  } finally {
    x.stop();
  }
});

it.each(['lost reply', 'detach', 'revoke', 'timeout', 'expired', 'different target'] as const)(
  'never retries a consumed opening with %s in transit',
  async (fault) => {
    const x = sharedDelivery();
    try {
      const first = x.tab(),
        second = x.tab();
      await x.publish();
      await waitFor(() => expect(second.hints).toHaveBeenCalledOnce());
      const message = first.hints.mock.calls[0]![0];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let resume!: () => void;
      x.claim.mockImplementationOnce(async (id) => {
        const accepted = await x.sender.claim!(id);
        if (!accepted) throw Error('unavailable');
        if (fault === 'lost reply') throw Error('reply lost');
        if (fault === 'different target') return { ...accepted, orderId: message.noticeId };
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        return accepted;
      });
      const closed = expect(first.preview.openOrderNotice!(message)).rejects.toThrow(
        'OPEN_GAME_NOTICE_UNAVAILABLE',
      );
      await vi.advanceTimersByTimeAsync(1);
      expect(x.claim).toHaveBeenCalledOnce();
      if (fault === 'detach') first.detach();
      if (fault === 'revoke') x.host.active = () => null;
      if (fault === 'timeout') await vi.advanceTimersByTimeAsync(4000);
      if (fault === 'expired') vi.mocked(Date.now).mockReturnValue(before + 30000);
      if (fault !== 'lost reply' && fault !== 'different target') resume();
      await closed;
      await expect(second.preview.openOrderNotice!(message)).rejects.toThrow();
      expect(await x.sender.claim!(message.noticeId)).toBeNull();
      expect(first.preview.orderNoticeActive!()).toBeNull();
      expect(x.request).not.toHaveBeenCalled();
      x.noWrite();
    } finally {
      vi.useRealTimers();
      x.stop();
    }
  },
);

it.each(['missing claim', 'same reader', 'long validity'] as const)(
  'rejects a revision-bound notice with %s before private lookup',
  async (fault) => {
    const x = noticeCase();
    x.resolve.mockResolvedValue({
      ...x.target,
      issuedAt: new Date(before - 1).toISOString(),
      expiresAt: new Date(before + (fault === 'long validity' ? 30000 : 9000)).toISOString(),
      rosterVersion: 9,
      orderVersion: 4,
    });
    if (fault !== 'missing claim')
      x.host.seatJournal!.notices!.claim = fault === 'same reader' ? x.resolve : vi.fn(x.resolve);
    const preview = x.reload();
    const hint = vi.fn();
    const stop = preview.subscribeOrderNotices!(hint);
    x.emit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hint).not.toHaveBeenCalled();
    await expect(preview.openOrderNotice!(x.event)).rejects.toThrow();
    expect(x.request).not.toHaveBeenCalled();
    x.noWrite();
    stop();
  },
);

function cancelledOrders() {
  const x = withDirectory();
  x.orders();
  x.r.status = 'cancelled';
  x.r.seats[0]!.state = 'pending';
  x.r.seats[2]!.state = x.r.seats[3]!.state = 'covered';
  x.r.myOrders[0]!.documentIds.push(id(63));
  for (const o of x.r.myOrders) o.paymentStatus = 'refunded';
  const extra = x.r.myOrders[1]!;
  x.request.mockImplementation((path) =>
    Promise.resolve(
      String(path).includes('/orders/')
        ? x.r.myOrders.find((o) => String(path).endsWith(o.orderId))
        : x.r,
    ),
  );
  return { ...x, extra };
}

it('opens only the selected returned order and returns to My games without buying or persisting', async () => {
  const x = cancelledOrders();
  render(<OpenGamesPage preview={x.preview} returning />);
  await screen.findByText('Игра отменена');
  expect(screen.queryByRole('list', { name: 'Состав' })).toBeNull();
  expect(screen.queryByText(/оплачено организатором|доплата добровольная/i)).toBeNull();
  expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull();
  const extra = screen.getByRole('region', { name: 'Ваша доплата' });
  const trigger = within(extra).getByRole('button', { name: /Заказ и чеки/ });
  fireEvent.click(trigger);
  expect(await screen.findByText('Документ № ' + id(62))).toBeVisible();
  expect(screen.getByText('Документ № ' + id(61))).toBeVisible();
  expect(screen.queryByText('Документ № ' + id(60))).toBeNull();
  expect(x.request.mock.calls.at(-1)?.[0]).toBe(
    '/game-sales/open-games/' + x.r.gameId + '/orders/' + id(13),
  );
  fireEvent.click(within(extra).getByRole('button', { name: 'К заказам' }));
  expect(trigger).toHaveFocus();
  expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Мои' })).toHaveAttribute('aria-pressed', 'true');
  expect(x.writes()).toHaveLength(0);
  expect(sessionStorage.length).toBe(0);
});

it.each(['day', 'grant', 'document', 'order', 'version', 'unavailable'] as const)(
  'hides cancelled order references on %s drift',
  async (change) => {
    const x = cancelledOrders();
    render(<OpenGamesPage preview={x.preview} returning />);
    const extra = await screen.findByRole('region', { name: 'Ваша доплата' });
    const original = structuredClone(x.extra);
    x.request.mockImplementationOnce(() => {
      if (change === 'day') x.index.games.length = 0;
      if (change === 'grant') x.host.active = () => ({ ...access, grantId: id(100) });
      if (change === 'document') original.documentIds[0] = id(92);
      if (change === 'order') original.orderId = id(12);
      if (change === 'version') original.orderVersion++;
      if (change === 'unavailable') return Promise.reject(Error('offline'));
      return Promise.resolve(original);
    });
    fireEvent.click(within(extra).getByRole('button', { name: /Заказ и чеки/ }));
    await screen.findByText(/Не удалось сверить заказ/);
    expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull();
    expect(x.writes()).toHaveLength(0);
  },
);

it('withdraws an open document list after the day silently changes', async () => {
  const x = cancelledOrders();
  render(<OpenGamesPage preview={x.preview} returning />);
  const extra = await screen.findByRole('region', { name: 'Ваша доплата' });
  fireEvent.click(within(extra).getByRole('button', { name: /Заказ и чеки/ }));
  await screen.findByText('Документ № ' + id(62));
  x.index.games[0]!.rosterVersion++;
  await waitFor(() => expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull(), {
    timeout: 2500,
  });
  expect(x.writes()).toHaveLength(0);
});

it('drops a delayed personal response across a change of viewer and never opens a second order', async () => {
  const x = cancelledOrders();
  render(<OpenGamesPage preview={x.preview} returning />);
  const extra = await screen.findByRole('region', { name: 'Ваша доплата' });
  let done!: (value: unknown) => void;
  x.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  fireEvent.click(within(extra).getByRole('button', { name: /Заказ и чеки/ }));
  await waitFor(() => expect(done).toBeDefined());
  x.host.active = () => ({ ...access, userId: id(100) });
  await act(async () => {
    x.notify();
    done(x.extra);
    await Promise.resolve();
  });
  await screen.findByText(/Не удалось проверить доступ/);
  expect(screen.queryByText(/Документ №|Заказ №|Возвращено полностью/)).toBeNull();
  expect(x.writes()).toHaveLength(0);
});

it('does not make the personal read after loss of directory membership', async () => {
  const x = cancelledOrders();
  render(<OpenGamesPage preview={x.preview} returning />);
  const extra = await screen.findByRole('region', { name: 'Ваша доплата' });
  x.index.games.length = 0;
  fireEvent.click(within(extra).getByRole('button', { name: /Заказ и чеки/ }));
  await screen.findByText(/Не удалось сверить заказ/);
  expect(x.request).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Документ №|Заказ №/)).toBeNull();
});

it('does not treat technical claims as payment while the top-up is being reviewed', async () => {
  const x = cancelledOrders();
  x.r.status = 'reconciling';
  render(<OpenGamesPage preview={x.preview} returning />);
  await screen.findByRole('article');
  expect(screen.getAllByText('на сверке')).toHaveLength(2);
  expect(screen.queryByText('оплачено организатором')).toBeNull();
  expect(x.writes()).toHaveLength(0);
});

function organizerDelivery(kind: 'seat' | 'topup' = 'topup') {
  const x = cancelledOrders();
  const scope = { access: { ...access }, stationId: x.r.stationId, day: '2030-01-16' };
  const read = vi.fn<SeatJournal['read']>();
  const reserve = vi.fn<SeatJournal['reserve']>();
  const source = {
    environment: 'test' as const,
    current: () => scope,
    directory: x.directory,
    roster: () => Promise.resolve(structuredClone(x.r)),
    read,
    context: x.host.context,
  };
  const delivery = createTestOrderDelivery(source);
  x.host.seatJournal = { read, reserve, notices: delivery.notices };
  const preview = createOpenGamePreview(x.host);
  const target = {
    gameId: x.r.gameId,
    orderId: kind === 'seat' ? id(12) : id(13),
    purpose: 'cancelled-organizer' as const,
  };
  const publish = () => delivery.publish(target);
  const privateReads = () =>
    x.request.mock.calls.filter(([url]) => String(url).includes('/orders/'));
  const checkNoCommand = () => {
    expect(x.writes()).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  };
  return { ...x, scope, source, delivery, preview, publish, target, privateReads, checkNoCommand };
}

it.each(['seat', 'topup'] as const)(
  'opens only the cancelled organizer %s after an explicit click',
  async (kind) => {
    const x = organizerDelivery(kind);
    if (kind === 'seat') {
      x.r.myOrders[0]!.paymentStatus = 'captured';
      x.r.myOrders[0]!.documentIds = [];
    } else delete x.r.myApplication;
    render(<OpenGamesPage preview={x.preview} returning />);
    await screen.findByText('Игра отменена');
    await act(async () => {
      expect(await x.publish()).toBe(true);
    });
    const trigger = await screen.findByRole('button', { name: 'Открыть заказ' });
    expect(x.privateReads()).toHaveLength(0);
    expect(screen.queryByText(/Заказ №|Документ №/)).toBeNull();
    fireEvent.click(trigger);
    const title = await screen.findByRole('heading', { name: 'Заказ отменённой игры' });
    expect(title).toHaveFocus();
    expect(screen.getByText('Заказ № ' + x.target.orderId)).toBeVisible();
    expect(screen.getByText(kind === 'seat' ? 'Оплачено' : 'Возвращено полностью')).toBeVisible();
    if (kind === 'seat') expect(screen.queryByText(/Возвращено полностью|Документ №/)).toBeNull();
    else expect(screen.getByText('Документ № ' + id(62))).toBeVisible();
    expect(screen.queryByText(/Приглашение закрыто/)).toBeNull();
    expect(screen.queryByText('Заказ № ' + (kind === 'seat' ? id(13) : id(12)))).toBeNull();
    expect(x.privateReads()).toHaveLength(1);
    x.scope.day = '2030-01-17';
    await waitFor(() => expect(screen.queryByText(/Заказ №|Документ №/)).toBeNull(), {
      timeout: 2600,
    });
    x.checkNoCommand();
  },
);
it.each(['state', 'organizer', 'station', 'order', 'duplicate', 'day', 'purpose'] as const)(
  'declines an organizer signal with invalid %s before delivery',
  async (fault) => {
    const x = organizerDelivery();
    const listener = vi.fn();
    const stop = x.preview.subscribeOrderNotices!(listener);
    if (fault === 'state') x.r.status = 'reconciling';
    if (fault === 'organizer') x.ctx.organizer = false;
    if (fault === 'station') x.scope.stationId = id(87);
    if (fault === 'order') x.target.orderId = id(73);
    if (fault === 'duplicate') x.r.myOrders.push({ ...x.extra });
    if (fault === 'day') x.scope.day = '2030-01-17';
    if (fault === 'purpose') Object.assign(x.target, { applicationId: id(90) });
    expect(await x.publish()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(x.privateReads()).toHaveLength(0);
    x.checkNoCommand();
    stop();
  },
);
it.each([
  'version',
  'grant',
  'roster',
  'docs',
  'scope',
  'station',
  'drift',
  'late',
  'access',
] as const)('withdraws a cancelled order pointer across %s changes', async (fault) => {
  const x = organizerDelivery();
  const events = vi.fn<(evt: OrderNotice) => void>();
  const stop = x.preview.subscribeOrderNotices!(events);
  expect(await x.publish()).toBe(true);
  await waitFor(() => expect(events).toHaveBeenCalledOnce());
  const signal = events.mock.calls[0]![0];
  expect(Object.keys(signal)).toEqual(['noticeId']);
  if (fault === 'version') x.extra.orderVersion++;
  if (fault === 'grant') x.scope.access.grantId = id(87);
  if (fault === 'roster') x.index.games[0]!.rosterVersion++;
  if (fault === 'docs') x.extra.documentIds.reverse();
  if (fault === 'scope') x.source.current = () => x.scope;
  if (fault === 'station') x.r.stationId = id(91);
  if (fault === 'access') x.host.active = () => null;
  const delayed = fault === 'late' || fault === 'drift';
  if (delayed)
    x.request.mockResolvedValueOnce(x.r).mockImplementationOnce(() => {
      const data = structuredClone(x.extra);
      if (fault === 'late') x.index.games.length = 0;
      else data.documentIds.reverse();
      return Promise.resolve(data);
    });
  await expect(x.preview.openOrderNotice!(signal)).rejects.toThrow();
  expect(x.privateReads()).toHaveLength(delayed ? 1 : 0);
  expect(x.preview.orderNoticeActive!()).toBeNull();
  await expect(x.preview.openOrderNotice!(signal)).rejects.toThrow();
  x.checkNoCommand();
  stop();
});
it('allows exactly one claim of a cancelled organizer notice', async () => {
  const x = organizerDelivery();
  const events = vi.fn<(event: OrderNotice) => void>();
  const stop = x.preview.subscribeOrderNotices!(events);
  expect(await x.publish()).toBe(true);
  await waitFor(() => expect(events).toHaveBeenCalledOnce());
  const evt = events.mock.calls[0]![0];
  const attempts = await Promise.allSettled([
    x.preview.openOrderNotice!(evt),
    x.preview.openOrderNotice!(evt),
  ]);
  expect(attempts.map((t) => t.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(await x.delivery.notices.claim!(evt.noticeId)).toBeNull();
  expect(x.privateReads()).toHaveLength(1);
  x.checkNoCommand();
  stop();
});
