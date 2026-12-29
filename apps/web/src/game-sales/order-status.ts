import type { components } from '@phub/api-contracts';

type Order = components['schemas']['GameSaleOrder'];
export type OrderSnapshot = Pick<components['schemas']['GameSaleCheckout'], 'order' | 'refunds'>;

const payment = {
  not_started: 'Не начата',
  registered: 'В обработке',
  registration_unknown: 'Проверяем платёж. Не оплачивайте повторно',
  authorized: 'Средства зарезервированы',
  captured: 'Платёж получен',
  declined: 'Оплата не прошла',
  unknown: 'Проверяем платёж. Не оплачивайте повторно',
} satisfies Record<Order['paymentStatus'], string>;

const receipt = {
  not_started: 'Ещё не сформирован',
  pending: 'Чек формируется',
  issued: 'Сформирован',
  failed: 'Проверяем отправку чека',
  unknown: 'Уточняем статус чека',
} satisfies Record<Order['receiptStatus'], string>;

const refund = {
  none: 'Нет',
  review: 'На рассмотрении',
  pending: 'Возврат обрабатывается',
  partial: 'Возвращена часть суммы',
  refunded: 'Средства возвращены',
  failed: 'Не выполнен. Обратитесь в поддержку',
  unknown: 'Проверяем возврат',
} satisfies Record<Order['refundStatus'], string>;

const service = {
  not_provided: 'Ещё не оказана',
  provided: 'Оказана',
  cancelled: 'Отменена',
  unknown: 'Уточняем статус',
} satisfies Record<Order['serviceStatus'], string>;

export function orderStatus(order: Order) {
  const cancelled = order.bookingStatus === 'cancelled' || order.serviceStatus === 'cancelled';
  const completed =
    !cancelled && order.bookingStatus === 'completed' && order.serviceStatus === 'provided';
  const confirmed =
    order.bookingStatus === 'confirmed' &&
    order.paymentStatus === 'captured' &&
    order.serviceStatus === 'not_provided' &&
    order.refundStatus !== 'refunded';
  return {
    cancelled,
    completed,
    booking: cancelled
      ? 'Игра отменена'
      : completed
        ? 'Игра завершена'
        : confirmed
          ? 'Корт забронирован'
          : 'Уточняем бронирование',
    payment: payment[order.paymentStatus],
    receipt: receipt[order.receiptStatus],
    refund: refund[order.refundStatus],
    service: service[order.serviceStatus],
  };
}

export function rubles(amount: number) {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: amount % 100 ? 2 : 0,
  }).format(amount / 100);
}

export function isId(value: string) {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

export function validOrder({ order, refunds }: OrderSnapshot) {
  return (
    order.saleScope === 'NEW_SALE_PREBLOCKED' &&
    [order.orderId, order.bookingId, order.stationId, order.courtId, order.gameId].every(isId) &&
    Number.isSafeInteger(order.version) &&
    order.version > 0 &&
    order.currency === 'RUB' &&
    Number.isSafeInteger(order.amountMinor) &&
    order.amountMinor > 0 &&
    Date.parse(order.startsAt) < Date.parse(order.endsAt) &&
    ['pending', 'confirmed', 'review', 'cancelled', 'completed'].includes(order.bookingStatus) &&
    Object.hasOwn(payment, order.paymentStatus) &&
    Object.hasOwn(receipt, order.receiptStatus) &&
    Object.hasOwn(refund, order.refundStatus) &&
    Object.hasOwn(service, order.serviceStatus) &&
    Array.isArray(refunds) &&
    refunds.every((row) => row.orderId === order.orderId)
  );
}

// Reconcile only the supplied rows, never derive a refund from a cancellation or a request.
export function refundBreakdown({ order, refunds }: OrderSnapshot) {
  const ids = new Set<string>();
  let returned = 0;
  let pending = 0;
  for (const row of refunds) {
    if (
      !isId(row.refundId) ||
      ids.has(row.refundId) ||
      row.currency !== 'RUB' ||
      !Number.isSafeInteger(row.amountMinor) ||
      row.amountMinor <= 0
    )
      return null;
    ids.add(row.refundId);
    if (row.status === 'confirmed') returned += row.amountMinor;
    if (row.status === 'pending' || row.status === 'approved') pending += row.amountMinor;
    if (row.status === 'unknown') return null;
  }
  if (
    returned + pending > order.amountMinor ||
    (returned === 0 && pending === 0) ||
    (order.refundStatus === 'refunded' && returned !== order.amountMinor) ||
    (order.refundStatus === 'partial' && (returned === 0 || returned >= order.amountMinor)) ||
    order.refundStatus === 'none'
  )
    return null;
  return { returned, pending };
}
