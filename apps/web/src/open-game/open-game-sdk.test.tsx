// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOpenSeatsClient, type PadlHubApiClient } from '@phub/api-sdk';
import { access, close, id, listing, stamp, underfilled } from './examples.js';
import { command, type Intent } from './open-game.js';
import { createOpenGamePreview, type OpenGameContext, type OpenGameHost } from './open-game-sdk.js';
import { OpenGamesPage } from './OpenGamesPage.js';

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
  const x = stand();
  x.orders();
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
  expect(within(extra).getByText(new RegExp(id(62)))).toBeVisible();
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
