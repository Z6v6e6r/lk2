// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import examples from '../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { ClosedGameCheckout, type ClosedGameCheckoutProps } from './ClosedGameCheckout.js';

type OfferStep = Extract<ClosedGameCheckoutProps, { step: 'offer' }>;
type OrderStep = Extract<ClosedGameCheckoutProps, { step: 'order' }>;

const offer = examples.offer as OfferStep['offer'];
const unknown = examples.unknown as OrderStep['checkout'];
const paid = examples.paid as OrderStep['checkout']['order'];
const operationKey = 'demo-order-01';
const slot = {
  step: 'offer',
  stationName: 'Учебная станция',
  courtName: 'Корт 2',
  hold: examples.hold,
  terms: { version: offer.termsVersion, text: 'Тестовые условия возврата' },
  receiptContact: { verified: true, id: examples.create.receiptContactId },
  offer,
  operationKey,
} as const;

function review() {
  return {
    ...slot,
    onConfirm: vi.fn<OfferStep['onConfirm']>().mockResolvedValue(),
    onRecover: vi.fn<OfferStep['onRecover']>().mockResolvedValue(),
    onRefreshOffer: vi.fn(),
  };
}

function original() {
  return {
    step: 'order' as const,
    orderId: unknown.order.orderId,
    checkout: unknown,
    onResume: vi.fn<OrderStep['onResume']>().mockResolvedValue(),
    onOpenPayment: vi.fn<OrderStep['onOpenPayment']>().mockResolvedValue(),
  };
}

const ready = {
  order: { ...unknown.order, paymentStatus: 'registered' as const },
  nextAction: 'request_payment' as const,
  receipts: [],
  refunds: [],
};
const payment = {
  version: ready.order.version,
  action: {
    ...examples.attempt,
    nextAction: 'open_payment' as const,
    handoffId: examples.hold.holdId,
    expiresAt: offer.expiresAt,
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(unknown.order.updatedAt));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ClosedGameCheckout', () => {
  it('requires explicit consent and sends only the agreed V1 fields once', async () => {
    const props = review();
    const user = userEvent.setup();
    const { container } = render(<ClosedGameCheckout {...props} />);
    expect(screen.getByText('Учебная станция · Корт 2')).toBeVisible();
    expect(screen.getByText(offer.sellerDisplayName)).toBeVisible();
    expect(screen.getByText(/18:00.*19:30/)).toBeVisible();
    expect(container.innerHTML).not.toContain(examples.create.receiptContactId);
    const submit = screen.getByRole('button', { name: /Оформить за 8\s000/ });
    expect(submit).toBeDisabled();
    await user.click(screen.getByText('Условия оплаты и отмены'));
    expect(screen.getByText('Тестовые условия возврата')).toBeVisible();
    await user.tab();
    expect(screen.getByRole('checkbox')).toHaveFocus();
    await user.keyboard(' ');
    expect(submit).toBeEnabled();
    await user.dblClick(submit);
    expect(props.onConfirm).toHaveBeenCalledExactlyOnceWith(examples.create, operationKey);
    expect(screen.queryByRole('button', { name: /Оформить/ })).toBeNull();
  });

  it('resets consent on a new quote, terms or receipt contact', () => {
    const props = review();
    const { rerender } = render(<ClosedGameCheckout {...props} />);
    for (const change of [
      { offer: { ...offer, amountMinor: 10001, priceVersion: 3 } },
      { offer: { ...offer, termsVersion: 2 }, terms: { version: 2, text: 'Новые условия' } },
      { receiptContact: { verified: true, id: examples.hold.holdId } },
    ]) {
      fireEvent.click(screen.getByRole('checkbox'));
      rerender(<ClosedGameCheckout {...props} {...change} />);
      expect(screen.getByRole('checkbox')).not.toBeChecked();
      expect(screen.getByRole('button')).toBeDisabled();
    }
  });

  it('stops at the earliest deadline, including an expiring hold', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(unknown.order.updatedAt));
    const hold = { ...examples.hold, expiresAt: new Date(Date.now() + 1000).toISOString() };
    const props = review();
    render(<ClosedGameCheckout {...props} hold={hold} />);
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить предложение' }));
    expect(props.onRefreshOffer).toHaveBeenCalledOnce();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('does not render a legacy path or allow an unverified contact, stale price or unmatched hold', () => {
    const props = review();
    const { rerender, container } = render(
      <ClosedGameCheckout
        {...props}
        offer={{ ...offer, saleScope: 'legacy' } as unknown as typeof offer}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    for (const change of [
      { receiptContact: { verified: false, id: examples.create.receiptContactId } },
      { receiptContact: null },
      { offer: { ...offer, expiresAt: unknown.order.updatedAt } },
      { offer: { ...offer, timeZone: 'invalid' } },
      { hold: { ...examples.hold, quoteId: examples.hold.holdId } },
      { terms: { version: 3, text: 'Другая редакция' } },
    ]) {
      rerender(<ClosedGameCheckout {...props} {...change} />);
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByRole('button', { name: /Оформить/ })).toBeNull();
    }
  });

  it.each(['unavailable', 'unsupported_right'] as const)(
    'offers a safe alternative for %s',
    (step) => {
      const choose = vi.fn();
      render(<ClosedGameCheckout step={step} onChooseAlternative={choose} />);
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать другое время' }));
      expect(choose).toHaveBeenCalledOnce();
      expect(screen.queryByRole('checkbox')).toBeNull();
    },
  );

  it('recovers a lost create response by its original key even if the quote changes', async () => {
    const props = review();
    props.onConfirm.mockRejectedValue(new Error('private-error'));
    const { rerender } = render(<ClosedGameCheckout {...props} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button'));
    await screen.findByText(/Не оплачивайте повторно/);
    rerender(<ClosedGameCheckout {...props} offer={{ ...offer, amountMinor: 10001 }} />);
    expect(screen.queryByText(/private-error/)).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Обновить статус' }));
    expect(props.onRecover).toHaveBeenCalledExactlyOnceWith(operationKey);
    expect(props.onConfirm).toHaveBeenCalledOnce();
  });

  it('reads the original order on uncertainty and never infers success from a return or a receipt', async () => {
    const props = original();
    props.onResume.mockRejectedValue(new Error('private-error'));
    const { rerender } = render(<ClosedGameCheckout {...props} payment={payment} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Обновить статус' }));
    expect(props.onResume).toHaveBeenCalledExactlyOnceWith(props.orderId);
    expect(screen.getByRole('alert')).toHaveTextContent('Статус пока недоступен');
    expect(screen.queryByText(/забронирован/)).toBeNull();
    expect(props.onOpenPayment).not.toHaveBeenCalled();
    rerender(
      <ClosedGameCheckout
        {...props}
        checkout={{ ...unknown, order: { ...paid, bookingStatus: 'review' } }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Уточняем бронирование');
    rerender(
      <ClosedGameCheckout
        {...props}
        checkout={{ ...unknown, order: { ...paid, receiptStatus: 'pending' } }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Корт забронирован. Проверяем готовность чека',
    );
    expect(screen.queryByRole('button', { name: /Перейти к оплате/ })).toBeNull();
  });

  it('consumes only the original active handoff once and never navigates to a provider URL', async () => {
    const props = original();
    const extra = { ...payment, action: { ...payment.action, url: 'https://ignored.invalid' } };
    const { rerender, container } = render(
      <ClosedGameCheckout {...props} checkout={ready} payment={extra} />,
    );
    await userEvent.setup().dblClick(screen.getByRole('button', { name: /Перейти к оплате/ }));
    expect(props.onOpenPayment).toHaveBeenCalledExactlyOnceWith(payment.action);
    expect(screen.queryByRole('link')).toBeNull();
    rerender(<ClosedGameCheckout {...props} checkout={ready} payment={payment} />);
    expect(screen.queryByRole('button', { name: /Перейти к оплате/ })).toBeNull();
    rerender(<ClosedGameCheckout {...props} checkout={ready} orderId={offer.stationId} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('blocks stale, mismatched and expired handoffs', () => {
    const props = original();
    const { rerender } = render(<ClosedGameCheckout {...props} checkout={ready} />);
    for (const stale of [
      { ...payment, version: 1 },
      { ...payment, action: { ...payment.action, handoffId: '' } },
      { ...payment, action: { ...payment.action, attemptId: '' } },
      { ...payment, action: { ...payment.action, orderId: offer.stationId } },
      { ...payment, action: { ...payment.action, expiresAt: unknown.order.updatedAt } },
    ]) {
      rerender(<ClosedGameCheckout {...props} checkout={ready} payment={stale} />);
      expect(screen.queryByRole('button', { name: /Перейти к оплате/ })).toBeNull();
    }
  });
});
