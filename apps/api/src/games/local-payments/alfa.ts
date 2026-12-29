import type { components } from '@phub/api-contracts';
import { z } from 'zod';

import {
  assertPinnedRoute,
  type PinnedSeller,
  type TestSettlementRoute,
} from './seller-profile.js';

export interface AlfaTestPort {
  readonly route: TestSettlementRoute;
  // Only an injected emulator. No environment lookups, network defaults or provider credentials.
  request(
    method: 'register.do' | 'getOrderStatusExtended.do',
    request: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<unknown>;
}

type State = Exclude<components['schemas']['GameSaleOrder']['paymentStatus'], 'not_started'>;
export type BankObservation = Readonly<{ paymentStatus: State; bankId: string | null }>;
type Expected = { attemptId: string; amountMinor: number; seller: PinnedSeller };

const uuid = z.uuid().toLowerCase();
const zero = z.union([z.literal('0'), z.literal(0)]);
const minor = z
  .union([z.int().nonnegative(), z.string().regex(/^(0|[1-9][0-9]{0,8})$/)])
  .transform(Number);
// Merchant identity is supplied by the emulator transport, not derived from user input.
const registration = z.strictObject({
  merchantId: uuid,
  errorCode: zero.optional(),
  orderId: uuid,
  formUrl: z.string().max(512),
});
const status = z.strictObject({
  merchantId: uuid,
  errorCode: zero,
  orderId: uuid,
  orderNumber: z.string().length(32),
  amount: minor,
  currency: minor,
  orderStatus: minor,
  actionCode: z.union([z.int(), z.string()]),
  chargeback: z.literal(false).optional(),
  refunds: z.array(z.never()).length(0).optional(),
  paymentAmountInfo: z.strictObject({
    paymentState: z.string(),
    totalAmount: minor,
    approvedAmount: minor,
    depositedAmount: minor,
    refundedAmount: z.literal(0).or(z.literal('0')),
  }),
});

async function request(
  port: AlfaTestPort,
  method: Parameters<AlfaTestPort['request']>[0],
  fields: Readonly<Record<string, string>>,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    return await Promise.race([
      port.request(method, fields, controller.signal),
      new Promise<null>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(null), { once: true }),
      ),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// The ledger issues one global UUID per attempt. An order may have another attempt
// only after reconciliation by the order owner.
function orderNumber(expected: Expected): string {
  return expected.attemptId.toLowerCase().replaceAll('-', '');
}

export async function registerAlfa(
  port: AlfaTestPort,
  expected: Expected,
): Promise<BankObservation> {
  assertPinnedRoute(expected.seller, port.route);
  const reply = registration.safeParse(
    await request(port, 'register.do', {
      orderNumber: orderNumber(expected),
      amount: String(expected.amountMinor),
      currency: '643',
    }),
  );
  if (
    !reply.success ||
    reply.data.merchantId !== expected.seller.merchantId ||
    reply.data.formUrl !==
      'https://alfa.rbsuat.com/payment/merchants/ecom2/payment_ru.html?mdOrder=' +
        reply.data.orderId
  )
    return { paymentStatus: 'registration_unknown', bankId: null };
  // No provider URL crosses this boundary. L08 owns the one-use payer handoff.
  return { paymentStatus: 'registered', bankId: reply.data.orderId };
}

function observe(expected: Expected, bankId: string | null, raw: unknown): BankObservation | null {
  const parsed = status.safeParse(raw);
  if (!parsed.success) return null;
  const s = parsed.data;
  const info = s.paymentAmountInfo;
  if (
    s.merchantId !== expected.seller.merchantId ||
    (bankId !== null && bankId !== s.orderId) ||
    s.orderNumber !== orderNumber(expected) ||
    s.amount !== expected.amountMinor ||
    s.currency !== 643 ||
    info.totalAmount !== expected.amountMinor
  )
    return null;

  const success = s.actionCode === 0 || s.actionCode === '0';
  if (
    s.orderStatus === 2 &&
    success &&
    info.paymentState === 'DEPOSITED' &&
    info.approvedAmount === s.amount &&
    info.depositedAmount === s.amount
  )
    return { paymentStatus: 'captured', bankId: s.orderId };
  if (
    s.orderStatus === 1 &&
    success &&
    info.paymentState === 'APPROVED' &&
    info.approvedAmount === s.amount &&
    info.depositedAmount === 0
  )
    return { paymentStatus: 'authorized', bankId: s.orderId };
  if (
    s.orderStatus === 0 &&
    String(s.actionCode) === '-100' &&
    info.paymentState === 'CREATED' &&
    info.approvedAmount === 0 &&
    info.depositedAmount === 0
  )
    return { paymentStatus: 'registered', bankId: s.orderId };
  if (
    s.orderStatus === 6 &&
    /^-?[1-9][0-9]*$/.test(String(s.actionCode)) &&
    info.paymentState === 'DECLINED' &&
    info.approvedAmount === 0 &&
    info.depositedAmount === 0
  )
    return { paymentStatus: 'declined', bankId: s.orderId };
  return null;
}

export async function readAlfa(
  port: AlfaTestPort,
  expected: Expected,
  bankId: string | null,
): Promise<BankObservation | null> {
  assertPinnedRoute(expected.seller, port.route);
  const first = observe(
    expected,
    bankId,
    await request(
      port,
      'getOrderStatusExtended.do',
      bankId !== null ? { orderId: bankId } : { orderNumber: orderNumber(expected) },
    ),
  );
  if (!first || bankId !== null || !first.bankId) return first;

  // A lost registration needs a second independent read by the recovered provider ID.
  assertPinnedRoute(expected.seller, port.route);
  const second = observe(
    expected,
    first.bankId,
    await request(port, 'getOrderStatusExtended.do', { orderId: first.bankId }),
  );
  return second?.paymentStatus === first.paymentStatus ? second : null;
}
