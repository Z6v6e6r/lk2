import { describe, expect, it, vi } from 'vitest';

import { dispatchGiftFiscalProfile, type FiscalWire } from './gift-certificate-fiscal-test.js';
import {
  giftTestProfileReference,
  type GiftTestProfile,
} from './gift-certificate-test-profiles.js';

const profile = {
  id: '90d54543-48d0-41fb-8d86-b1ee89d813fc',
  revision: 1,
  environment: 'test',
  bank: 'alfa',
  route: 'direct',
  account: 'fixture-uat',
  bankPassword: 'fixture-acquirer-password',
  cashboxAccount: 'fixture-cashbox',
  cashboxSecret: 'fixture-cashbox-secret',
  seller: 'Synthetic testing seller',
  inn: '9900000017',
} satisfies GiftTestProfile;

const reference = giftTestProfileReference(profile);
const paymentId = 'c6ac53f7-c0f9-4cca-9324-afc46820a62d';
const submit = { action: 'submit', reference, paymentId, amountMinor: 125055 };
const poll = { ...submit, action: 'poll', providerReceiptId: 'fixture-receipt' };

describe('isolated gift certificate fiscal socket', () => {
  it('rejects credentials supplied from the payment service and an unprovisioned snapshot', async () => {
    const wire = vi.fn<FiscalWire>();
    await expect(
      dispatchGiftFiscalProfile({ ...submit, cashboxSecret: 'override' }, [profile], wire),
    ).rejects.toThrow();
    await expect(dispatchGiftFiscalProfile(submit, [], wire)).rejects.toThrow();
    await expect(
      dispatchGiftFiscalProfile(submit, [{ ...profile, cashboxAccount: 'other-merchant' }], wire),
    ).rejects.toThrow();
    expect(wire).not.toHaveBeenCalled();
  });

  it('treats a queued CloudKassir response as acceptance without a fiscal stamp', async () => {
    const wire = vi
      .fn<FiscalWire>()
      .mockResolvedValueOnce({
        status: 200,
        body: { Success: true, Model: { Id: 'fixture-receipt' } },
      });
    await expect(dispatchGiftFiscalProfile(submit, [profile], wire)).resolves.toEqual({
      status: 'QUEUED',
      providerReceiptId: 'fixture-receipt',
    });
    const [options, body] = wire.mock.calls[0]!;
    expect(options).toMatchObject({
      hostname: 'api.cloudpayments.ru',
      headers: { 'X-Request-ID': paymentId },
    });
    expect(JSON.parse(body!)).toMatchObject({
      InvoiceId: paymentId,
      CustomerReceipt: {
        Items: [{ Price: 1250.55, Method: 3, Object: 10, Vat: null, UnitCode: 0 }],
        Amounts: { Electronic: 1250.55 },
      },
    });
  });

  it.each([
    { OrganizationInn: '9000000017' },
    { Amount: 0 },
    { InvoiceId: 'other' },
    { Type: 'IncomeReturn' },
  ])('does not confirm a CloudKassir receipt whose proof contains %o', async (overrides) => {
    const wire = vi
      .fn<FiscalWire>()
      .mockResolvedValueOnce({ status: 200, body: { Success: true, Model: 'Processed' } })
      .mockResolvedValueOnce({
        status: 200,
        body: {
          Success: true,
          Model: {
            AdditionalData: {
              Id: 'fixture-receipt',
              InvoiceId: paymentId,
              Amount: 1250.55,
              Type: 'Income',
              OrganizationInn: profile.inn,
              FiscalNumber: '9999000000000001',
              DocumentNumber: '12',
              FiscalSign: '13',
              ...overrides,
            },
          },
        },
      });
    await expect(dispatchGiftFiscalProfile(poll, [profile], wire)).resolves.toBeUndefined();
    expect(wire).toHaveBeenCalledTimes(2);
  });

  it('does not retry a CloudKassir income when the receipt ID is unknown', async () => {
    const wire = vi.fn<FiscalWire>();
    await expect(
      dispatchGiftFiscalProfile({ ...submit, action: 'poll' }, [profile], wire),
    ).resolves.toBeUndefined();
    expect(wire).not.toHaveBeenCalled();
  });
});
