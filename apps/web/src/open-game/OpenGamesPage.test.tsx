// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenGamesPage } from './OpenGamesPage.js';
import { access, close, feed, held, id, listing, underfilled } from './examples.js';
import {
  checkedFeed,
  command,
  type OpenGame,
  type OpenGamePreview,
  type OpenGameFeed,
} from './open-game.js';

const before = close - 20 * 60_000;
beforeEach(() => {
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '1');
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '0');
  vi.spyOn(Date, 'now').mockReturnValue(before);
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function host(...games: OpenGame[]) {
  let invalidate: () => void = () => {};
  const read = vi.fn<OpenGamePreview['read']>().mockResolvedValue(feed(...games));
  const send = vi.fn<OpenGamePreview['send']>().mockResolvedValue(undefined);
  const preview: OpenGamePreview = {
    environment: 'test',
    active: () => access,
    subscribe(fn) {
      invalidate = fn;
      return () => {
        invalidate = () => {};
      };
    },
    read,
    send,
  };
  return {
    preview,
    read,
    send,
    refresh: () => invalidate(),
  };
}
const click = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
async function show(x: ReturnType<typeof host>) {
  const ui = render(<OpenGamesPage preview={x.preview} />);
  await screen.findByRole('article');
  return ui;
}
it('has no entry in real account mode or outside local preview', () => {
  const { preview, read } = host(listing());
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '1');
  const page = render(<OpenGamesPage preview={preview} />);
  expect(page.container).toBeEmptyDOMElement();
  vi.stubEnv('VITE_LK2_REAL_ACCOUNT', '0');
  vi.stubEnv('VITE_LK2_LOCAL_PREVIEW', '0');
  page.rerender(<OpenGamesPage preview={preview} />);
  expect(read).not.toHaveBeenCalled();
});
it('does not duplicate repeated listings and rejects a conflicting revision', async () => {
  const g = listing();
  const x = host(g, structuredClone(g));
  await show(x);
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(() => checkedFeed(feed(g, { ...g, rosterVersion: 5 }), access, before)).toThrow(
    'CONFLICT',
  );
  expect(screen.getByText('25 ₽')).toBeInTheDocument();
  click('Занять место');
  expect(screen.getByRole('group', { name: 'Подтверждение действия' })).toHaveFocus();
  expect(x.send).not.toHaveBeenCalled();
  click('Подтвердить');
  expect(x.send).toHaveBeenCalledWith(
    expect.objectContaining({ intent: 'apply', expectedVersion: 4, operationKey: id(7) }),
  );
  await screen.findByText(/уже отправлено/);
});
it('shows organizer terms, submits once even after an uncertain creation and only announces publication on readback', async () => {
  const g = listing();
  g.status = 'draft';
  g.mine.organizer = true;
  g.mine.keys = { create: id(22) };
  g.mine.seatOffer!.seats = [1];
  g.mine.seatOffer!.amountMinor = 2501;
  g.seats.forEach((s) => (s.state = 'available'));
  const x = host(g);
  x.send.mockRejectedValueOnce(Error('secret'));
  const ui = render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText(/Сейчас нет открытых игр/);
  click('Создать');
  expect(screen.getByText(/после подтверждения оплаты организатора/)).toBeInTheDocument();
  click('Создать игру');
  click('Подтвердить');
  await screen.findByText(/уже отправлено/);
  expect(screen.queryByText('Игра опубликована')).toBeNull();
  ui.unmount();
  render(<OpenGamesPage preview={x.preview} />);
  await screen.findByText(/Сейчас нет открытых игр/);
  click('Создать');
  expect(screen.queryByText('Создать игру')).toBeNull();
  expect(x.send).toHaveBeenCalledTimes(1);
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.key(0)).not.toContain(access.userId);
  const published = underfilled(1);
  published.status = 'recruiting';
  delete published.mine.topUpOffer;
  x.read.mockResolvedValue(feed(published));
  click('Мои');
  click('Обновить статус');
  await screen.findByText('Игра опубликована');
});
it('a player who loses the final seat sees only the queue and no payment link', async () => {
  const g = held();
  g.seats[2]!.state = 'paid';
  await show(host(g));
  expect(screen.queryByRole('button', { name: /Оплатить/ })).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByText('Место недоступно')).toBeInTheDocument();
  expect(screen.queryByRole('timer')).toBeNull();
});
it('queues the fifth player and lets them leave the queue without a payment', async () => {
  const g = listing();
  g.seats.forEach((s) => (s.state = 'paid'));
  g.mine.keys = { queue: id(16) };
  const queued = structuredClone(g);
  queued.mine.myApplication = {
    applicationId: id(21),
    applicationVersion: 1,
    state: 'queued',
    queuePosition: 1,
  };
  queued.mine.keys = { leave: id(17) };
  const x = host(g);
  await show(x);
  x.read.mockResolvedValue(feed(queued));
  click('Встать в очередь');
  click('Подтвердить');
  await screen.findByText(/в очереди · №1/);
  click('Покинуть очередь');
  click('Подтвердить');
  await screen.findByText(/уже отправлено/);
  expect(x.send.mock.calls.map(([c]) => c.intent)).toEqual(['queue', 'leave']);
});
it('only the invited player may accept before the exact deadline', async () => {
  const g = held();
  delete g.mine.myOrder;
  g.seats[2]!.state = 'invited';
  g.mine.myApplication!.state = 'invited';
  g.mine.keys = { acceptInvite: id(18) };
  const x = host(g);
  await show(x);
  expect(screen.getByRole('timer')).toHaveTextContent('10 мин 00 с');
  click('Принять приглашение');
  vi.mocked(Date.now).mockReturnValue(close - 10 * 60_000);
  click('Подтвердить');
  await screen.findByText('Срок истёк');
  expect(x.send).not.toHaveBeenCalled();
});
it('returns from the bank by reading the current private order and never charges again on ambiguous status', async () => {
  const x = host(held());
  const ui = await show(x);
  const check = held();
  check.mine.myOrder!.paymentStatus = 'unknown';
  x.read.mockResolvedValue(feed(check));
  click('Оплатить место');
  click(/Оплатить 25/);
  await screen.findByText('Проверяем оплату');
  expect(x.send).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /Оплатить/ })).toBeNull();
  check.mine.myOrder!.paymentStatus = 'captured';
  check.mine.myApplication!.state = 'paid';
  check.seats[2]!.state = 'paid';
  check.mine.keys = { leave: id(25) };
  await act(async () => {
    window.dispatchEvent(new Event('pageshow'));
    await Promise.resolve();
  });
  expect(screen.getByText('Вы в составе')).toBeInTheDocument();
  ui.unmount();
  sessionStorage.clear();
  await show(x);
  expect(screen.getByText('Ваш заказ')).toBeInTheDocument();
  expect(screen.getByText('25 ₽')).toBeInTheDocument();
  click('Выйти из игры');
  click('Подтвердить');
  expect(x.send.mock.calls[1]?.[0].intent).toBe('leave');
  await screen.findByText(/уже отправлено/);
});
it.each(['tenantId', 'grantId', 'userId'] as const)(
  'rejects a foreign %s on a personal order',
  async (field) => {
    const g = held();
    g.mine.myOrder!.access[field] = id(26);
    const x = host(g);
    const ui = render(<OpenGamesPage preview={x.preview} />);
    await screen.findByText(/Не удалось проверить доступ/);
    expect(ui.container).not.toHaveTextContent('Ясенево');
    expect(ui.container.innerHTML).not.toContain(id(26));
  },
);
it('renders no foreign bank information, masks stale reads and drops an outdated session', async () => {
  const g = held();
  Object.assign(g.seats[1]!, {
    bankUrl: 'https://example.invalid/pay',
    otherReceipt: 'foreign-receipt',
  });
  const x = host(g);
  const ui = await show(x);
  expect(ui.container.innerHTML).not.toMatch(/example.invalid|foreign-receipt/);
  let resolve!: (value: OpenGameFeed) => void;
  const old = new Promise<OpenGameFeed>((done) => {
    resolve = done;
  });
  x.read.mockReturnValueOnce(old);
  click('Обновить статус');
  x.preview.active = () => null;
  act(() => x.refresh());
  await act(async () => {
    resolve(feed(g));
    await old;
  });
  expect(screen.queryByRole('article')).toBeNull();
  expect(x.send).not.toHaveBeenCalled();
});
it.each([1, 2, 3] as const)(
  'binds voluntary consent for %i players to D01 seat identities and requires single-player conversion',
  async (count) => {
    vi.mocked(Date.now).mockReturnValue(close);
    const x = host(underfilled(count));
    await show(x);
    click('Доплатить остаток');
    const submit = screen.getByRole('button', { name: /Доплатить \d+/ });
    if (count === 1) {
      expect(submit).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox'));
    }
    fireEvent.click(submit);
    expect(x.send).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: 'acceptTopUp',
        expectedVersion: 4,
        confirmConversion: count === 1,
        offer: {
          offerId: id(13),
          priceVersion: 1,
          termsVersion: 2,
          seats: [1, 2, 3, 4].slice(count),
          acceptedAmountMinor: (4 - count) * 2500,
        },
      }),
    );
    await screen.findByText(/уже отправлено/);
  },
);
it('revokes consent on roster change, never opens top-up too early or on unresolved payment', async () => {
  const g = underfilled(2);
  expect(command(g, 'acceptTopUp', close - 1)).toBeUndefined();
  expect(command(g, 'acceptTopUp', close + 900000)).toBeUndefined();
  vi.mocked(Date.now).mockReturnValue(close);
  const x = host(g);
  await show(x);
  click('Доплатить остаток');
  g.rosterVersion++;
  click(/Доплатить 50/);
  await screen.findByRole('article');
  expect(x.send).not.toHaveBeenCalled();
  g.rosterVersion--;
  g.seats[2]!.state = 'pending';
  expect(command(g, 'acceptTopUp', close)).toBeUndefined();
});
it('shows cancellation and refund after decline, without exposing anyone else’s order', async () => {
  const g = underfilled(2);
  vi.mocked(Date.now).mockReturnValue(close);
  const x = host(g);
  await show(x);
  const cancelled = structuredClone(g);
  cancelled.status = 'cancelled';
  cancelled.mine.myOrder!.refund = 'refunded';
  x.read.mockResolvedValue(feed(cancelled));
  click('Отказаться от доплаты');
  click('Подтвердить');
  await screen.findByText('Игра отменена');
  expect(screen.getByText(/Ваша оплата возвращена/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Доплатить/ })).toBeNull();
});
it('does not accept stale snapshots, different prices, unsupported seller, expired hold or a closed game', () => {
  const base = held();
  expect(() => checkedFeed(feed(base), access, close + 1800000)).toThrow('EXPIRED');
  expect(command(base, 'pay', close - 10 * 60000)).toBeUndefined();
  for (const change of [
    (g: OpenGame) => {
      g.mine.myOrder!.amountMinor += 1;
    },
    (g: OpenGame) => {
      g.mine.seatOffer!.sellerName = 'Другой клуб';
    },
    (g: OpenGame) => {
      g.status = 'cancelled';
    },
    (g: OpenGame) => {
      g.mine.seatOffer!.rosterVersion += 1;
    },
    (g: OpenGame) => {
      g.mine.myOrder!.refund = 'pending';
    },
    (g: OpenGame) => {
      delete g.mine.receiptContactId;
    },
  ]) {
    const g = held();
    change(g);
    expect(command(g, 'pay', before)).toBeUndefined();
  }
});
it('drops an unconfirmed hold when the actor changes before the final click', async () => {
  const x = host(held());
  await show(x);
  click('Оплатить место');
  x.preview.active = () => ({ ...access, grantId: id(78) });
  click(/Оплатить 25/);
  await screen.findByText(/Не удалось проверить доступ/);
  expect(x.send).not.toHaveBeenCalled();
});
it('does not reattempt a top-up after an unresolved bank response or resell covered seats', () => {
  const g = underfilled(2);
  g.mine.myOrder = {
    ...g.mine.myOrder!,
    kind: 'topup',
    seats: [3, 4],
    amountMinor: 5000,
    paymentStatus: 'unknown',
  };
  expect(command(g, 'acceptTopUp', close)).toBeUndefined();
  g.status = 'confirmed';
  g.mine.myOrder.paymentStatus = 'captured';
  g.seats[2]!.state = 'covered';
  g.seats[3]!.state = 'covered';
  expect(command(g, 'apply', close)).toBeUndefined();
  expect(command(g, 'acceptTopUp', close)).toBeUndefined();
});
it('offers a replacement only for a valid invitation and discards a changed seat', () => {
  const g = held();
  delete g.mine.myOrder;
  g.mine.myApplication!.state = 'invited';
  g.seats[2]!.state = 'invited';
  g.mine.keys = { acceptInvite: id(18) };
  expect(command(g, 'acceptInvite', before)).toMatchObject({
    application: { applicationId: id(9), applicationVersion: 2 },
  });
  g.seats[2]!.state = 'paid';
  expect(command(g, 'acceptInvite', before)).toBeUndefined();
});
it('keeps the confirmed exit at the same exclusive recruitment boundary as D03', () => {
  const g = held();
  g.status = 'confirmed';
  g.mine.myApplication!.state = 'paid';
  g.mine.myOrder!.paymentStatus = 'captured';
  g.seats[2]!.state = 'paid';
  g.mine.keys = { leave: id(62) };
  expect(command(g, 'leave', close - 1)).toMatchObject({ intent: 'leave' });
  expect(command(g, 'leave', close)).toBeUndefined();
  expect(command(g, 'leave', close + 1)).toBeUndefined();
});
it.each(['create', 'apply', 'acceptInvite'] as const)(
  'requires the current receipt contact for %s',
  (intent) => {
    const g = intent === 'acceptInvite' ? held() : listing();
    if (intent === 'create') {
      g.status = 'draft';
      g.mine.organizer = true;
    }
    if (intent === 'acceptInvite') {
      delete g.mine.myOrder;
      g.mine.myApplication!.state = 'invited';
      g.seats[2]!.state = 'invited';
    }
    g.mine.keys = { [intent]: id(63) };
    expect(command(g, intent, before)).toMatchObject({ intent, receiptContactId: id(5) });
    delete g.mine.receiptContactId;
    expect(command(g, intent, before)).toBeUndefined();
    g.mine.receiptContactId = 'not-a-contact';
    expect(command(g, intent, before)).toBeUndefined();
  },
);
it('does not request or pass a receipt contact to join the queue', () => {
  const g = listing();
  g.seats.forEach((s) => (s.state = 'paid'));
  g.mine.keys = { queue: id(65) };
  const queued = command(g, 'queue', before);
  expect(queued).toBeDefined();
  expect(queued).not.toHaveProperty('receiptContactId');
  delete g.mine.receiptContactId;
  expect(command(g, 'queue', before)).toEqual(queued);
});
it('supports keyboard navigation through the filters and opening an offer', async () => {
  const user = userEvent.setup();
  await show(host(listing()));
  await user.tab();
  expect(screen.getByRole('button', { name: 'Обновить статус' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Игры' })).toHaveFocus();
  await user.tab();
  await user.keyboard('{Enter}');
  expect(screen.getByText('Вы ещё не записались на игру.')).toBeInTheDocument();
});
