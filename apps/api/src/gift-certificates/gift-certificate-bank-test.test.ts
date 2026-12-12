import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { giftCertificateBankTests } from './gift-certificate-bank-test.js';

const orderId = '0224229e-607d-4c33-9efc-30943d097f62';
const amountMinor = 750000;
const payment = { orderId, amountMinor };
const tbank = {
  GIFT_CERTIFICATE_TBANK_TEST_TERMINAL: 'fixtureDEMO',
  GIFT_CERTIFICATE_TBANK_TEST_PASSWORD: 'unit-test',
};
const alfa = {
  GIFT_CERTIFICATE_ALFA_TEST_USER: 'fixture-api',
  GIFT_CERTIFICATE_ALFA_TEST_PASSWORD: 'unit-test',
};
const tbankResult = {
  Success: true,
  ErrorCode: '0',
  TerminalKey: 'fixtureDEMO',
  OrderId: orderId,
  Amount: amountMinor,
  PaymentId: '12345',
  Status: 'CONFIRMED',
};
const alfaId = '9500f774-1f91-4b9d-9e83-0c8ca098a93d';
const alfaResult = {
  errorCode: '0',
  actionCode: 0,
  orderStatus: 2,
  orderNumber: orderId.replaceAll('-', ''),
  amount: amountMinor,
  currency: '810',
  paymentAmountInfo: { paymentState: 'DEPOSITED', depositedAmount: amountMinor, refundedAmount: 0 },
};

describe('gift certificate test acquirers', () => {
  it('pins T-Bank DEMO, signs the request and accepts a bank-hosted form', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        ...tbankResult,
        Status: 'NEW',
        PaymentURL: 'https://pay.tbank-online.com/ABC123',
      }),
    );
    const result = await giftCertificateBankTests(tbank, fetcher).TBANK_TEST?.register(payment);
    expect(result).toEqual({
      paymentId: '12345',
      formUrl: 'https://pay.tbank-online.com/ABC123',
    });
    const call = fetcher.mock.calls[0];
    expect(call?.[0]).toBe('https://securepay.tinkoff.ru/v2/Init');
    expect(call?.[1]?.redirect).toBe('error');
    const body = call?.[1]?.body;
    if (typeof body !== 'string') throw new Error('Expected JSON request');
    const request: unknown = JSON.parse(body);
    const redirect = `https://padlhub.su/giftcard-preview/?orderId=${orderId}&bankTest=1`;
    expect(request).toMatchObject({
      OrderId: orderId,
      PayType: 'O',
      Amount: amountMinor,
      SuccessURL: redirect,
      FailURL: redirect,
      Receipt: {
        Email: 'receipt@example.test',
        Items: [{ Quantity: 1, Price: amountMinor, Amount: amountMinor, PaymentMethod: 'advance' }],
        Payments: { Electronic: amountMinor },
      },
    });
    const token = createHash('sha256')
      .update(
        `${amountMinor}PadlHub — тестовый сертификат${redirect}https://padlhub.su/giftcard-preview/tbank-demo-notification${orderId}unit-testO${redirect}fixtureDEMO`,
      )
      .digest('hex');
    expect(request).toMatchObject({ Token: token });
    expect(() =>
      giftCertificateBankTests(
        { ...tbank, GIFT_CERTIFICATE_TBANK_TEST_TERMINAL: 'production' },
        fetcher,
      ),
    ).toThrow('DEMO');
  });

  it.each([
    { Status: 'AUTHORIZED' },
    { Amount: 1 },
    { PaymentId: 'other' },
    { TerminalKey: 'otherDEMO' },
    { OrderId: 'wrong' },
  ])(
    'rejects a T-Bank status that does not confirm the entire pinned payment: %o',
    async (override) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...tbankResult, ...override }));
      await expect(
        giftCertificateBankTests(tbank, fetcher).TBANK_TEST?.getStatus({
          ...payment,
          paymentId: '12345',
        }),
      ).resolves.toBe('PENDING');
    },
  );

  it('accepts a confirmed T-Bank DEMO status and rejects an untrusted form origin', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(tbankResult));
    const adapter = giftCertificateBankTests(tbank, fetcher).TBANK_TEST;
    await expect(adapter?.getStatus({ ...payment, paymentId: '12345' })).resolves.toBe('CONFIRMED');
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://securepay.tinkoff.ru/v2/GetState');
    expect(() =>
      adapter?.parseFormUrl('https://securepay.tinkoff.ru@evil.invalid/new/id', '12345'),
    ).toThrow();
  });

  it.each(['alfa.rbsuat.com', 'uatpayment2way.com'])(
    'registers an Alfa UAT order on %s and verifies a full deposit',
    async (host) => {
      const formUrl = `https://${host}/payment/merchants/ecom2/payment_ru.html?mdOrder=${alfaId}`;
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ orderId: alfaId, formUrl }))
        .mockResolvedValueOnce(Response.json(alfaResult));
      const adapter = giftCertificateBankTests(alfa, fetcher).ALFA_TEST;
      await expect(adapter?.register(payment)).resolves.toEqual({ paymentId: alfaId, formUrl });
      await expect(adapter?.getStatus({ ...payment, paymentId: alfaId })).resolves.toBe(
        'CONFIRMED',
      );
      expect(fetcher.mock.calls[0]?.[0]).toBe('https://alfa.rbsuat.com/payment/rest/register.do');
      const registration = fetcher.mock.calls[0]?.[1]?.body;
      const status = fetcher.mock.calls[1]?.[1]?.body;
      if (!(registration instanceof URLSearchParams) || !(status instanceof URLSearchParams)) {
        throw new Error('Expected form requests');
      }
      expect(registration.get('orderNumber')).toBe(orderId.replaceAll('-', ''));
      expect(status.get('orderId')).toBe(alfaId);
      expect(() => adapter?.parseFormUrl(`${formUrl}&mdOrder=wrong`, alfaId)).toThrow();
    },
  );

  it.each([
    `https://uatpayment2way.com.example.test/payment/merchants/ecom2/payment_ru.html?mdOrder=${alfaId}`,
    `http://uatpayment2way.com/payment/merchants/ecom2/payment_ru.html?mdOrder=${alfaId}`,
    `https://uatpayment2way.com/sandbox/?mdOrder=${alfaId}`,
    'https://uatpayment2way.com/payment/merchants/ecom2/payment_ru.html?mdOrder=wrong',
  ])('rejects an invalid Alfa UAT form URL: %s', (url) => {
    const adapter = giftCertificateBankTests(alfa).ALFA_TEST;
    expect(() => adapter?.parseFormUrl(url, alfaId)).toThrow();
  });

  it.each([
    { orderStatus: 1 },
    { amount: 1 },
    { currency: '840' },
    { orderNumber: 'different' },
    { paymentAmountInfo: { ...alfaResult.paymentAmountInfo, refundedAmount: 1 } },
    { paymentAmountInfo: { ...alfaResult.paymentAmountInfo, depositedAmount: 1 } },
  ])(
    'rejects an Alfa status that does not confirm the entire pinned payment: %o',
    async (override) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...alfaResult, ...override }));
      await expect(
        giftCertificateBankTests(alfa, fetcher).ALFA_TEST?.getStatus({
          ...payment,
          paymentId: alfaId,
        }),
      ).resolves.toBe('PENDING');
    },
  );
});

describe('terminal gift checkout outcomes', () => {
  it.each([
    ['REJECTED', 'FAILED'],
    ['CANCELED', 'CANCELLED'],
    ['DEADLINE_EXPIRED', 'CANCELLED'],
    ['AUTH_FAIL', 'PENDING'],
  ])('maps a matched T-Bank %s without issuing a certificate', async (Status, expected) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...tbankResult, Status }));
    await expect(
      giftCertificateBankTests(tbank, fetcher).TBANK_TEST?.getStatus({
        ...payment,
        paymentId: '12345',
      }),
    ).resolves.toBe(expected);
  });

  it.each([
    [6, 'FAILED'],
    [3, 'CANCELLED'],
    [5, 'PENDING'],
  ])('maps a matched Alfa %s without issuing a certificate', async (orderStatus, expected) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...alfaResult, orderStatus, actionCode: 7 }));
    await expect(
      giftCertificateBankTests(alfa, fetcher).ALFA_TEST?.getStatus({
        ...payment,
        paymentId: alfaId,
      }),
    ).resolves.toBe(expected);
  });
});

describe('Alfa UAT gift certificate fiscal basket', () => {
  it('omits the basket by default', async () => {
    const formUrl = `https://alfa.rbsuat.com/payment/merchants/ecom2/payment_ru.html?mdOrder=${alfaId}`;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ orderId: alfaId, formUrl }));
    await giftCertificateBankTests(alfa, fetcher).ALFA_TEST?.register(payment);
    const registration = fetcher.mock.calls[0]?.[1]?.body;
    if (!(registration instanceof URLSearchParams)) throw new Error('Expected form request');
    expect(registration.has('orderBundle')).toBe(false);
  });

  const alfaWithReceipt = {
    ...alfa,
    GIFT_CERTIFICATE_ALFA_TEST_RECEIPT: 'cloudkassir-via-bank',
  } as const;

  it('sends one synthetic advance in kopecks only on the opted-in Alfa registration', async () => {
    const formUrl = `https://alfa.rbsuat.com/payment/merchants/ecom2/payment_ru.html?mdOrder=${alfaId}`;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ orderId: alfaId, formUrl }))
      .mockResolvedValueOnce(Response.json(alfaResult));
    const adapter = giftCertificateBankTests(alfaWithReceipt, fetcher).ALFA_TEST;
    await adapter?.register(payment);
    await adapter?.getStatus({ ...payment, paymentId: alfaId });
    const registration = fetcher.mock.calls[0]?.[1]?.body;
    const status = fetcher.mock.calls[1]?.[1]?.body;
    if (!(registration instanceof URLSearchParams) || !(status instanceof URLSearchParams)) {
      throw new Error('Expected form requests');
    }
    expect(registration.get('amount')).toBe(String(amountMinor));
    expect(registration.getAll('orderBundle')).toHaveLength(1);
    expect(Buffer.byteLength(registration.toString())).toBeLessThan(4096);
    expect(JSON.parse(registration.get('orderBundle') ?? 'null')).toEqual({
      customerDetails: { email: 'receipt@example.test' },
      cartItems: {
        items: [
          {
            positionId: 1,
            itemCode: 'GIFT-TEST',
            name: 'Тестовый подарочный сертификат PadlHub',
            quantity: { value: '1', measure: 'шт' },
            itemPrice: amountMinor,
            itemAmount: amountMinor,
            tax: { taxType: 0 },
            itemAttributes: {
              attributes: [
                { name: 'paymentMethod', value: '3' },
                { name: 'paymentObject', value: '10' },
              ],
            },
          },
        ],
      },
    });
    expect(status.has('orderBundle')).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid receipt amount %s before registration',
    async (amountMinor) => {
      const fetcher = vi.fn<typeof fetch>();
      await expect(
        giftCertificateBankTests(alfaWithReceipt, fetcher).ALFA_TEST?.register({
          orderId,
          amountMinor,
        }),
      ).rejects.toThrow('Invalid Alfa test receipt amount');
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('does not retry a rejected fiscal basket without receipt data', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ errorCode: '8' }));
    await expect(
      giftCertificateBankTests(alfaWithReceipt, fetcher).ALFA_TEST?.register(payment),
    ).rejects.toThrow('Alfa registration not confirmed');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
