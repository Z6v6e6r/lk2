import { sign } from 'node:crypto';
import { request as requestSocket } from 'node:http';
import type { RequestOptions } from 'node:https';

import { z } from 'zod';

import {
  giftTestProfileReference,
  type GiftTestProfile,
} from './gift-certificate-test-profiles.js';

const label = 'Тестовый подарочный сертификат PadlHub';
const email = 'receipt@example.test';
const receiptId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const base = {
  action: z.enum(['submit', 'poll']),
  paymentId: z.string().uuid(),
  amountMinor: z.number().int().positive().max(999999999),
  providerReceiptId: receiptId.optional(),
  inn: z.string().regex(/^(?:\d{10}|\d{12})$/),
};
const command = z.discriminatedUnion('bank', [
  z
    .object({
      ...base,
      bank: z.literal('alfa'),
      cashboxAccount: z.string().min(1).max(120),
      cashboxSecret: z.string().min(1).max(1024),
    })
    .strict(),
  z
    .object({
      ...base,
      bank: z.literal('tbank'),
      cashboxAccount: z.string().min(1).max(32),
      clientCertificate: z.string().min(1).max(16384),
      clientKey: z.string().min(1).max(16384),
      signingKey: z.string().min(1).max(16384),
    })
    .strict(),
]);
const fiscalNumber = z.string().regex(/^\d{16}$/);
const documentNumber = z.string().regex(/^\d{1,15}$/);
const fiscalSign = z.string().regex(/^\d{1,10}$/);
const proof = z.object({ fiscalNumber, documentNumber, fiscalSign }).strict();
const outcome = z.discriminatedUnion('status', [
  z.object({ providerReceiptId: receiptId, status: z.literal('QUEUED') }).strict(),
  z.object({ providerReceiptId: receiptId, status: z.literal('PROCESSED'), proof }).strict(),
]);

type DirectProfile = Extract<GiftTestProfile, { route: 'direct' }>;
export type GiftFiscalResult = z.infer<typeof outcome>;
export type FiscalWire = (
  options: RequestOptions,
  body?: string,
) => Promise<{ status: number; body: unknown }>;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function decimalDigits(value: unknown): string {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))
    ? String(value)
    : '';
}

function processed(
  id: string,
  fn: unknown,
  fd: unknown,
  fp: unknown,
): GiftFiscalResult | undefined {
  const validated = proof.safeParse({
    fiscalNumber: decimalDigits(fn),
    documentNumber: decimalDigits(fd),
    fiscalSign: decimalDigits(fp),
  });
  return validated.success
    ? { providerReceiptId: id, status: 'PROCESSED', proof: validated.data }
    : undefined;
}

function matchingAmount(value: unknown, amountMinor: number): boolean {
  return typeof value === 'number' && Math.abs(value * 100 - amountMinor) < 0.00001;
}

export async function executeGiftFiscalTestCommand(
  raw: unknown,
  wire: FiscalWire,
): Promise<GiftFiscalResult | undefined> {
  const validated = command.safeParse(raw);
  if (!validated.success) throw new Error('Invalid gift fiscal command');
  const input = validated.data;
  const amount = input.amountMinor / 100;
  if (input.bank === 'alfa') {
    const authorization =
      'Basic ' + Buffer.from(input.cashboxAccount + ':' + input.cashboxSecret).toString('base64');
    const cloud = (path: string, value: Record<string, unknown>, key?: string) =>
      wire(
        {
          hostname: 'api.cloudpayments.ru',
          port: 443,
          path,
          method: 'POST',
          headers: { Authorization: authorization, ...(key ? { 'X-Request-ID': key } : {}) },
        },
        JSON.stringify(value),
      );
    if (input.action === 'submit') {
      const queued = await cloud(
        '/kkt/receipt',
        {
          Inn: input.inn,
          Type: 'Income',
          InvoiceId: input.paymentId,
          CustomerReceipt: {
            Items: [
              {
                Label: label,
                Price: amount,
                Quantity: 1,
                Amount: amount,
                Vat: null,
                Method: 3,
                Object: 10,
                UnitCode: 0,
              },
            ],
            TaxationSystem: 1,
            Amounts: { Electronic: amount },
            Email: email,
            CalculationPlace: 'https://padlhub.su/giftcard-preview/',
            IsInternetPayment: true,
          },
        },
        input.paymentId,
      );
      const packet = queued.body;
      const parsed =
        queued.status === 200 &&
        isRecord(packet) &&
        packet.Success === true &&
        isRecord(packet.Model)
          ? receiptId.safeParse(packet.Model.Id)
          : undefined;
      return parsed?.success ? { providerReceiptId: parsed.data, status: 'QUEUED' } : undefined;
    }
    const id = input.providerReceiptId;
    if (!id) return undefined;
    const status = await cloud('/kkt/receipt/status/get', { Id: id });
    if (
      status.status !== 200 ||
      !isRecord(status.body) ||
      status.body.Success !== true ||
      status.body.Model !== 'Processed'
    )
      return undefined;
    const detail = await cloud('/kkt/receipt/get', { Id: id });
    if (
      detail.status !== 200 ||
      !isRecord(detail.body) ||
      detail.body.Success !== true ||
      !isRecord(detail.body.Model)
    )
      return undefined;
    const stamp = detail.body.Model.AdditionalData;
    return isRecord(stamp) &&
      stamp.Id === id &&
      stamp.InvoiceId === input.paymentId &&
      stamp.OrganizationInn === input.inn &&
      stamp.Type === 'Income' &&
      matchingAmount(stamp.Amount, input.amountMinor)
      ? processed(id, stamp.FiscalNumber, stamp.DocumentNumber, stamp.FiscalSign)
      : undefined;
  }

  const orange: RequestOptions = {
    hostname: 'apip.orangedata.ru',
    port: 2443,
    cert: input.clientCertificate,
    key: input.clientKey,
  };
  if (input.action === 'submit') {
    const body = JSON.stringify({
      id: input.paymentId,
      inn: input.inn,
      group: input.cashboxAccount,
      key: input.inn,
      content: {
        ffdVersion: 4,
        type: 1,
        positions: [
          {
            text: label,
            quantity: 1,
            price: amount,
            tax: 6,
            paymentMethodType: 3,
            paymentSubjectType: 10,
            quantityMeasurementUnit: 0,
          },
        ],
        checkClose: { taxationSystem: 1, payments: [{ type: 2, amount }] },
        customerContact: email,
        isInternetStore: true,
      },
    });
    const signature = sign('RSA-SHA256', Buffer.from(body), input.signingKey).toString('base64');
    const result = await wire(
      {
        ...orange,
        path: '/api/v2/documents/',
        method: 'POST',
        headers: { 'X-Signature': signature },
      },
      body,
    );
    return result.status === 201
      ? { providerReceiptId: input.paymentId, status: 'QUEUED' }
      : undefined;
  }
  if (input.providerReceiptId && input.providerReceiptId !== input.paymentId) return undefined;
  const result = await wire({
    ...orange,
    path: `/api/v2/documents/${input.inn}/status/${input.paymentId}`,
    method: 'GET',
  });
  const doc = result.body;
  if (
    result.status !== 200 ||
    !isRecord(doc) ||
    doc.id !== input.paymentId ||
    doc.companyINN !== input.inn ||
    !isRecord(doc.content) ||
    doc.content.type !== 1 ||
    !isRecord(doc.content.checkClose)
  )
    return undefined;
  const payments = doc.content.checkClose.payments;
  if (
    !Array.isArray(payments) ||
    payments.length !== 1 ||
    !isRecord(payments[0]) ||
    payments[0].type !== 2 ||
    !matchingAmount(payments[0].amount, input.amountMinor)
  )
    return undefined;
  return processed(input.paymentId, doc.fsNumber, doc.documentNumber, doc.fp);
}

const reference = z.string().regex(/^[0-9a-f]{64}$/);
const dispatch = z
  .object({
    reference,
    action: base.action,
    paymentId: base.paymentId,
    amountMinor: base.amountMinor,
    providerReceiptId: base.providerReceiptId,
  })
  .strict();

export function findGiftFiscalProfile(profiles: readonly GiftTestProfile[], id: unknown) {
  const validated = reference.safeParse(id);
  return validated.success
    ? profiles.find(
        (profile): profile is DirectProfile =>
          profile.route === 'direct' && giftTestProfileReference(profile) === validated.data,
      )
    : undefined;
}

export async function dispatchGiftFiscalProfile(
  raw: unknown,
  profiles: readonly GiftTestProfile[],
  wire: FiscalWire,
) {
  const validated = dispatch.safeParse(raw);
  if (!validated.success) throw new Error('Invalid gift fiscal dispatch');
  const { reference: id, ...request } = validated.data;
  const profile = findGiftFiscalProfile(profiles, id);
  if (!profile) throw new Error('Test fiscal profile is not enabled at egress');
  const credentials =
    profile.bank === 'alfa'
      ? { cashboxSecret: profile.cashboxSecret }
      : {
          clientCertificate: profile.clientCertificate,
          clientKey: profile.clientKey,
          signingKey: profile.signingKey,
        };
  return executeGiftFiscalTestCommand(
    {
      ...request,
      bank: profile.bank,
      inn: profile.inn,
      cashboxAccount: profile.cashboxAccount,
      ...credentials,
    },
    wire,
  );
}

function fiscalSocketRequest(socketPath: string, path: string, body: string) {
  return new Promise<GiftFiscalResult | undefined>((resolve, reject) => {
    const request = requestSocket(
      {
        socketPath,
        path,
        method: 'POST',
        headers: { 'Content-Length': Buffer.byteLength(body) },
        signal: AbortSignal.timeout(13000),
      },
      (response) => {
        void (async () => {
          if (response.statusCode === 204) {
            response.resume();
            return undefined;
          }
          if (response.statusCode !== 200) {
            response.resume();
            throw new Error('Test fiscal result unavailable');
          }
          let bytes = '';
          for await (const chunk of response) {
            bytes += String(chunk);
            if (bytes.length > 1024) throw new Error('Invalid fiscal result');
          }
          return outcome.parse(JSON.parse(bytes));
        })().then(resolve, reject);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

export function giftCertificateDirectTestFiscal(profile: DirectProfile, socketPath: string) {
  const id = giftTestProfileReference(profile);
  return {
    canPollUnknown: profile.bank === 'tbank',
    async checkAvailability() {
      await fiscalSocketRequest(socketPath, '/test-fiscal-ready', JSON.stringify(id));
    },
    execute(input: Omit<z.infer<typeof dispatch>, 'reference'>) {
      return fiscalSocketRequest(
        socketPath,
        '/test-fiscal',
        JSON.stringify({ ...input, reference: id }),
      );
    },
  };
}
