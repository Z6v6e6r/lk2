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

// Date.parse alone accepts local times and rolls February 31 into March. Check
// the calendar date before applying the offset, which may change the UTC day.
export function saleTime(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  )
    return NaN;
  const day = value.slice(0, 10);
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(value);
}

export function validOrder({ order, refunds }: OrderSnapshot) {
  return (
    order?.saleScope === 'NEW_SALE_PREBLOCKED' &&
    [order.orderId, order.bookingId, order.stationId, order.courtId, order.gameId].every(isId) &&
    Number.isSafeInteger(order.version) &&
    order.version > 0 &&
    order.currency === 'RUB' &&
    Number.isSafeInteger(order.amountMinor) &&
    order.amountMinor > 0 &&
    saleTime(order.startsAt) < saleTime(order.endsAt) &&
    Number.isFinite(saleTime(order.updatedAt)) &&
    ['pending', 'confirmed', 'review', 'cancelled', 'completed'].includes(order.bookingStatus) &&
    typeof order.paymentStatus === 'string' &&
    Object.hasOwn(payment, order.paymentStatus) &&
    typeof order.receiptStatus === 'string' &&
    Object.hasOwn(receipt, order.receiptStatus) &&
    typeof order.refundStatus === 'string' &&
    Object.hasOwn(refund, order.refundStatus) &&
    typeof order.serviceStatus === 'string' &&
    Object.hasOwn(service, order.serviceStatus) &&
    Array.isArray(refunds) &&
    refunds.length <= 64 &&
    refunds.every(
      (row) =>
        row?.orderId === order.orderId &&
        isId(row.refundId) &&
        Number.isSafeInteger(row.version) &&
        row.version > 0 &&
        row.currency === 'RUB' &&
        Number.isSafeInteger(row.amountMinor) &&
        row.amountMinor > 0 &&
        ['requested', 'approved', 'pending', 'unknown', 'confirmed', 'rejected'].includes(
          row.status,
        ),
    )
  );
}

// Reconcile only the supplied rows, never derive a refund from a cancellation or a request.
export function refundBreakdown({ order, refunds }: OrderSnapshot) {
  const ids = new Set<string>();
  let returned = 0;
  let pending = 0;
  for (const row of refunds) {
    const key = row.refundId.toLowerCase();
    if (ids.has(key)) return null;
    ids.add(key);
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
