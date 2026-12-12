import { createHash } from 'node:crypto';
import { request as requestSocket } from 'node:http';
import { Readable } from 'node:stream';

import type { AppConfig } from '@phub/config';
import type { GiftCertificateBankTestProvider } from '@phub/gift-certificates';

import { giftCertificateDirectTestFiscal } from './gift-certificate-fiscal-test.js';
import {
  giftTestProfileReference,
  readGiftTestProfiles,
} from './gift-certificate-test-profiles.js';

const TBANK_DEMO_ENDPOINT = 'https://securepay.tinkoff.ru/v2';
const ALFA_UAT_ENDPOINT = 'https://alfa.rbsuat.com/payment/rest';
const PREVIEW_URL = 'https://padlhub.su/giftcard-preview/';

export type GiftBankStatus = 'CONFIRMED' | 'FAILED' | 'CANCELLED' | 'PENDING';

type Payment = { readonly orderId: string; readonly amountMinor: number };
export type BankRegistration = { readonly paymentId: string; readonly formUrl: string };
export interface GiftCertificateBankTest {
  readonly profile?: { id: string; route: 'bank' | 'direct'; seller: string };
  readonly fiscal?: ReturnType<typeof giftCertificateDirectTestFiscal>;
  register(payment: Payment): Promise<BankRegistration>;
  getStatus(payment: Payment & { readonly paymentId: string }): Promise<GiftBankStatus>;
  parseFormUrl(value: unknown, paymentId: string): string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid bank response');
  }
  return value as Record<string, unknown>;
}

function minorAmount(value: unknown): number | undefined {
  if (typeof value === 'string' && /^\d{1,12}$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function statusField(value: unknown, target: string): boolean {
  return value === target || (typeof value === 'number' && String(value) === target);
}

function formUrl(value: unknown, hosts: readonly string[]): URL {
  if (typeof value !== 'string' || value.length > 1500) throw new Error('Invalid bank form URL');
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    !hosts.includes(url.host) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('Invalid bank form URL');
  }
  return url;
}

async function bankRequest(
  fetcher: typeof fetch,
  url: string,
  contentType: string,
  body: string | URLSearchParams,
): Promise<Record<string, unknown>> {
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, Accept: 'application/json' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(6_000),
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty bank response');
  try {
    if (!response.ok) throw new Error('Bank request failed');
    let byteCount = 0;
    const decoder = new TextDecoder();
    let json = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return object(JSON.parse(json + decoder.decode()));
      byteCount += chunk.value.byteLength;
      if (byteCount > 32_768) throw new Error('Bank response exceeds limit');
      json += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function returnUrl(orderId: string): string {
  const url = new URL(PREVIEW_URL);
  url.searchParams.set('orderId', orderId);
  url.searchParams.set('bankTest', '1');
  return url.href;
}

function demoReceipt(amountMinor: number) {
  return {
    Email: 'receipt@example.test',
    Taxation: 'usn_income',
    Items: [
      {
        Name: 'Тестовый подарочный сертификат PadlHub',
        Price: amountMinor,
        Quantity: 1,
        Amount: amountMinor,
        Tax: 'none',
        PaymentMethod: 'advance',
        PaymentObject: 'payment',
        MeasurementUnit: 'шт',
      },
    ],
    Payments: { Electronic: amountMinor },
  };
}

function createTBank(
  terminal: string,
  password: string,
  fetcher: typeof fetch,
  useBankReceipt = true,
): GiftCertificateBankTest {
  if (!/^[A-Za-z0-9_-]{1,60}DEMO$/.test(terminal)) throw new Error('T-Bank DEMO terminal required');

  function request(
    method: 'Init' | 'GetState',
    fields: Record<string, string | number>,
    receipt?: ReturnType<typeof demoReceipt>,
  ) {
    const data = { ...fields, TerminalKey: terminal };
    const token = createHash('sha256')
      .update(
        Object.entries({ ...data, Password: password })
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([, value]) => String(value))
          .join(''),
      )
      .digest('hex');
    return bankRequest(
      fetcher,
      `${TBANK_DEMO_ENDPOINT}/${method}`,
      'application/json',
      JSON.stringify({ ...data, Token: token, ...(receipt ? { Receipt: receipt } : {}) }),
    );
  }

  function matches(result: Record<string, unknown>, payment: Payment): boolean {
    return (
      result.Success === true &&
      statusField(result.ErrorCode, '0') &&
      result.TerminalKey === terminal &&
      result.OrderId === payment.orderId &&
      minorAmount(result.Amount) === payment.amountMinor
    );
  }

  function parseFormUrl(value: unknown): string {
    const url = formUrl(value, [
      'pay.tbank.ru',
      'pay.tbank-online.com',
      'securepayments.tinkoff.ru',
      'securepay.tinkoff.ru',
    ]);
    if (!/^\/(?:new\/)?[A-Za-z0-9_-]+\/?$/.test(url.pathname))
      throw new Error('Invalid T-Bank form path');
    return url.href;
  }

  return {
    async register(payment) {
      const redirect = returnUrl(payment.orderId);
      const result = await request(
        'Init',
        {
          OrderId: payment.orderId,
          Amount: payment.amountMinor,
          Description: 'PadlHub — тестовый сертификат',
          PayType: 'O',
          SuccessURL: redirect,
          FailURL: redirect,
          NotificationURL: `${PREVIEW_URL}tbank-demo-notification`,
        },
        useBankReceipt ? demoReceipt(payment.amountMinor) : undefined,
      );
      const id: unknown = result.PaymentId;
      const paymentId = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id;
      if (
        !matches(result, payment) ||
        typeof paymentId !== 'string' ||
        !/^\d{1,20}$/.test(paymentId)
      ) {
        throw new Error('T-Bank registration not confirmed');
      }
      return { paymentId, formUrl: parseFormUrl(result.PaymentURL) };
    },
    async getStatus(payment) {
      const result = await request('GetState', { PaymentId: payment.paymentId });
      if (
        !matches(result, payment) ||
        !statusField(result.PaymentId, payment.paymentId) ||
        (result.Currency !== undefined &&
          !statusField(result.Currency, '643') &&
          result.Currency !== 'RUB')
      )
        return 'PENDING';

      if (result.Status === 'REJECTED') return 'FAILED';
      if (result.Status === 'CANCELED' || result.Status === 'DEADLINE_EXPIRED') return 'CANCELLED';
      return result.Status === 'CONFIRMED' ? 'CONFIRMED' : 'PENDING';
    },
    parseFormUrl,
  };
}

// Synthetic UAT only. The merchant account selects CloudKassir and the tax system.
function alfaTestBasket(amountMinor: number, useFfd12: boolean) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('Invalid Alfa test receipt amount');
  }
  return JSON.stringify({
    customerDetails: { email: 'receipt@example.test' },
    cartItems: {
      items: [
        {
          positionId: 1,
          itemCode: 'GIFT-TEST',
          name: 'Тестовый подарочный сертификат PadlHub',
          quantity: { value: '1', measure: useFfd12 ? '0' : 'шт' },
          itemPrice: amountMinor,
          itemAmount: amountMinor,
          tax: { taxType: 0 },
          itemAttributes: {
            attributes: [
              { name: 'paymentMethod', value: '3' }, // Advance
              { name: 'paymentObject', value: '10' }, // Payment
            ],
          },
        },
      ],
    },
  });
}

function createAlfa(
  username: string,
  useBankReceipt: boolean,
  password: string,
  fetcher: typeof fetch,
  useFfd12 = false,
): GiftCertificateBankTest {
  function request(
    method: 'register.do' | 'getOrderStatusExtended.do',
    fields: Record<string, string>,
  ) {
    return bankRequest(
      fetcher,
      `${ALFA_UAT_ENDPOINT}/${method}`,
      'application/x-www-form-urlencoded',
      new URLSearchParams({ userName: username, password, ...fields }),
    );
  }

  function parseFormUrl(value: unknown, paymentId: string): string {
    const url = formUrl(value, ['alfa.rbsuat.com', 'uatpayment2way.com']);
    if (
      !url.pathname.startsWith('/payment/merchants/') ||
      url.searchParams.getAll('mdOrder').length !== 1 ||
      url.searchParams.get('mdOrder') !== paymentId
    ) {
      throw new Error('Invalid Alfa form path or order');
    }
    return url.href;
  }

  return {
    async register(payment) {
      const result = await request('register.do', {
        orderNumber: payment.orderId.replaceAll('-', ''),
        amount: String(payment.amountMinor),
        returnUrl: returnUrl(payment.orderId),
        failUrl: returnUrl(payment.orderId),
        description: 'PadlHub — тестовый сертификат',
        language: 'ru',
        ...(useBankReceipt ? { orderBundle: alfaTestBasket(payment.amountMinor, useFfd12) } : {}),
      });
      const paymentId = result.orderId;
      if (
        (result.errorCode !== undefined && !statusField(result.errorCode, '0')) ||
        typeof paymentId !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(paymentId)
      ) {
        throw new Error('Alfa registration not confirmed');
      }
      return { paymentId, formUrl: parseFormUrl(result.formUrl, paymentId) };
    },
    async getStatus(payment) {
      const result = await request('getOrderStatusExtended.do', { orderId: payment.paymentId });
      if (
        !statusField(result.errorCode, '0') ||
        result.orderNumber !== payment.orderId.replaceAll('-', '') ||
        !(statusField(result.currency, '810') || statusField(result.currency, '643')) ||
        minorAmount(result.amount) !== payment.amountMinor
      )
        return 'PENDING';

      if (statusField(result.orderStatus, '6')) return 'FAILED';
      if (statusField(result.orderStatus, '3')) return 'CANCELLED';
      if (!statusField(result.actionCode, '0') || !statusField(result.orderStatus, '2'))
        return 'PENDING';
      const details = object(result.paymentAmountInfo);
      return details.paymentState === 'DEPOSITED' &&
        minorAmount(details.depositedAmount) === payment.amountMinor &&
        minorAmount(details.refundedAmount) === 0
        ? 'CONFIRMED'
        : 'PENDING';
    },
    parseFormUrl,
  };
}

const socketPaths = new Map<string, string>([
  [`${TBANK_DEMO_ENDPOINT}/Init`, '/tbank-init'],
  [`${TBANK_DEMO_ENDPOINT}/GetState`, '/tbank-status'],
  [`${ALFA_UAT_ENDPOINT}/register.do`, '/alfa-register'],
  [`${ALFA_UAT_ENDPOINT}/getOrderStatusExtended.do`, '/alfa-status'],
]);

function socketTransport(socketPath: string): typeof fetch {
  return (input, options) =>
    new Promise((resolve, reject) => {
      const path = typeof input === 'string' && socketPaths.get(input);
      if (!path || options?.method !== 'POST') {
        reject(new Error('Invalid bank egress request'));
        return;
      }
      const payload = options.body;
      if (typeof payload !== 'string' && !(payload instanceof URLSearchParams)) {
        reject(new Error('Invalid bank egress payload'));
        return;
      }
      const body = typeof payload === 'string' ? payload : payload.toString();
      const request = requestSocket(
        {
          socketPath,
          path,
          method: 'POST',
          headers: { 'Content-Length': Buffer.byteLength(body) },
          ...(options.signal ? { signal: options.signal } : {}),
        },
        (response) => {
          resolve(
            new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, {
              status: response.statusCode ?? 502,
            }),
          );
        },
      );
      request.on('error', reject);
      request.end(body);
    });
}

export function giftCertificateBankTests(
  config: Pick<
    AppConfig,
    | 'GIFT_CERTIFICATE_TBANK_TEST_TERMINAL'
    | 'GIFT_CERTIFICATE_TBANK_TEST_PASSWORD'
    | 'GIFT_CERTIFICATE_ALFA_TEST_RECEIPT'
    | 'GIFT_CERTIFICATE_ALFA_TEST_USER'
    | 'GIFT_CERTIFICATE_ALFA_TEST_PASSWORD'
    | 'GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET'
    | 'GIFT_CERTIFICATE_TEST_PROFILE_FILE'
  >,
  fetcher: typeof fetch = config.GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET
    ? socketTransport(config.GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET)
    : fetch,
): Partial<Record<GiftCertificateBankTestProvider, GiftCertificateBankTest>> {
  if (config.GIFT_CERTIFICATE_TEST_PROFILE_FILE) {
    const socket = config.GIFT_CERTIFICATE_BANK_TEST_EGRESS_SOCKET;
    if (!socket) throw new Error('Expected private gift preview socket');
    const profiles = readGiftTestProfiles(config.GIFT_CERTIFICATE_TEST_PROFILE_FILE);
    return Object.fromEntries(
      profiles.map((profile) => {
        const viaBank = profile.route === 'bank';
        const adapter =
          profile.bank === 'tbank'
            ? createTBank(profile.account, profile.bankPassword, fetcher, viaBank)
            : createAlfa(profile.account, viaBank, profile.bankPassword, fetcher, true);
        return [
          profile.bank === 'tbank' ? 'TBANK_TEST' : 'ALFA_TEST',
          {
            ...adapter,
            profile: {
              id: giftTestProfileReference(profile),
              route: profile.route,
              seller: profile.seller,
            },
            ...(profile.route === 'direct'
              ? { fiscal: giftCertificateDirectTestFiscal(profile, socket) }
              : {}),
          },
        ];
      }),
    );
  }
  const terminal = config.GIFT_CERTIFICATE_TBANK_TEST_TERMINAL;
  const terminalPassword = config.GIFT_CERTIFICATE_TBANK_TEST_PASSWORD;
  const user = config.GIFT_CERTIFICATE_ALFA_TEST_USER;
  const alfaPassword = config.GIFT_CERTIFICATE_ALFA_TEST_PASSWORD;
  return {
    ...(terminal && terminalPassword
      ? { TBANK_TEST: createTBank(terminal, terminalPassword, fetcher) }
      : {}),
    ...(user && alfaPassword
      ? {
          ALFA_TEST: createAlfa(
            user,
            config.GIFT_CERTIFICATE_ALFA_TEST_RECEIPT === 'cloudkassir-via-bank',
            alfaPassword,
            fetcher,
          ),
        }
      : {}),
  };
}
