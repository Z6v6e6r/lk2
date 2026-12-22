// Extracted from the validated gift106 adapters at 16d263c3c. No pilot database or credentials.
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { z } from 'zod';
import { hash, digits, type inspection } from './device.js';
import { storefrontCustomAmountMinimumMinor } from '../../packages/gift-certificates/src/storefront.js';
export const uuid = z
  .string()
  .uuid()
  .refine((v) => v === v.toLowerCase());
export const amount = z.number().int().min(storefrontCustomAmountMinimumMinor).max(100000000);
export const saleAmount = z.number().int().min(1000).max(100000000);
type Method = 'register.do' | 'getOrderStatusExtended.do';
export type Bank = (method: Method, fields: URLSearchParams) => Promise<unknown>;

export function alfaTransport(secret: string, caFile: string, merchant: string): Bank {
  const ca = new X509Certificate(readFileSync(caFile)).raw;
  if (
    !/^[a-z0-9_-]{2,40}$/.test(merchant) ||
    !secret ||
    secret.length > 200 ||
    /[\r\n]/.test(secret) ||
    createHash('sha256').update(ca).digest('hex') !==
      'd26d2d0231b7c39f92cc738512ba54103519e4405d68b5bd703e9788ca8ecf31'
  )
    throw new Error('BANK_CREDENTIAL_INVALID');
  return (method, fields) =>
    new Promise((resolve, reject) => {
      if (!['register.do', 'getOrderStatusExtended.do'].includes(method))
        throw new Error('BANK_METHOD');
      const body = new URLSearchParams(fields);
      body.set('userName', merchant + '-api');
      body.set('password', secret);
      const req = request(
        {
          hostname: 'pay.alfabank.ru',
          port: 443,
          path: '/payment/rest/' + method,
          method: 'POST',
          ca: new X509Certificate(ca).toString(),
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
          agent: false,
          signal: AbortSignal.timeout(10000),
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Correlation-ID': randomUUID(),
          },
        },
        (res) => {
          const fail = () => reject(new Error('BANK_RESPONSE_UNKNOWN'));
          res.on('error', fail);
          res.on('aborted', fail);
          if (res.statusCode !== 200) {
            res.destroy();
            fail();
            return;
          }
          let size = 0;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 131072) {
              res.destroy();
              fail();
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            try {
              if (!res.complete || size > 131072) return fail();
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
            } catch {
              fail();
            }
          });
        },
      );
      req.on('error', () => reject(new Error('BANK_TRANSPORT_UNKNOWN')));
      req.end(body.toString());
    });
}

const zero = z.union([z.literal('0'), z.literal(0)]);
const minor = z
  .union([z.number().int().nonnegative().safe(), z.string().regex(/^(0|[1-9][0-9]{0,8})$/)])
  .transform(Number);
const emptyMetadata = z.array(z.never()).length(0).optional();
export const processing = z
  .object({
    errorCode: z.union([z.literal('7'), z.literal(7)]),
    errorMessage: z.literal(
      'Происходит процессинг данной транзакции. Пожалуйста, повторите запрос позднее',
    ),
    attributes: emptyMetadata,
    merchantOrderParams: emptyMetadata,
    transactionAttributes: emptyMetadata,
  })
  .strict();
const refundOperations = z
  .array(
    z.object({
      actionCode: z.union([zero, z.literal('000')]),
      amount: minor.refine((value) => value > 0),
    }),
  )
  .min(1)
  .max(128);
const status = z.object({
  refunds: z.unknown().optional(),
  errorCode: zero,
  orderId: uuid.optional(),
  attributes: z
    .array(z.object({ name: z.string(), value: z.unknown() }))
    .max(128)
    .optional(),
  chargeback: z.literal(false).optional(),
  orderNumber: z.string(),
  orderStatus: minor,
  actionCode: zero.optional().or(z.number().int()).or(z.string()),
  currency: minor,
  amount: minor,
  paymentAmountInfo: z
    .object({
      paymentState: z.string(),
      depositedAmount: minor,
      refundedAmount: minor,
      approvedAmount: minor.optional(),
      totalAmount: minor.optional(),
    })
    .optional(),
});
type Row = {
  order_id: string;
  attempt_id: string;
  bank_id: string | null;
  state: string;
  refunded_minor: number;
};
export function observation(row: Row, raw: unknown, amountMinor: number) {
  const parsed = status.safeParse(raw);
  if (!parsed.success) return null;
  const s = parsed.data;
  const ids = (s.attributes ?? []).filter((a) => a.name.trim().toLowerCase() === 'mdorder');
  if (ids.length > 1 || (ids.length === 1 && ids[0]?.name !== 'mdOrder')) return null;
  const attr = ids[0];
  const md = attr ? uuid.safeParse(attr.value) : undefined;
  if (md && (!md.success || (s.orderId && s.orderId.toLowerCase() !== md.data.toLowerCase())))
    return null;
  const bank = (s.orderId ?? md?.data)?.toLowerCase();
  if (
    !bank ||
    (row.bank_id && bank !== row.bank_id) ||
    s.orderNumber !== row.order_id.replaceAll('-', '') ||
    s.amount !== amountMinor ||
    s.currency !== 643
  )
    return null;
  const details = s.paymentAmountInfo;
  if (details?.totalAmount !== undefined && details.totalAmount !== amountMinor) return null;
  if (
    details?.refundedAmount === 0 &&
    s.refunds !== undefined &&
    (!Array.isArray(s.refunds) || s.refunds.length !== 0)
  )
    return null;
  if (s.orderStatus === 0) {
    if (
      !['UNKNOWN', 'REGISTERING', 'REGISTERED'].includes(row.state) ||
      row.refunded_minor !== 0 ||
      ![-100, '-100'].includes(s.actionCode ?? '') ||
      details?.paymentState !== 'CREATED' ||
      details.approvedAmount !== 0 ||
      details.depositedAmount !== 0 ||
      details.refundedAmount !== 0 ||
      details.totalAmount !== amountMinor
    )
      return null;
    return { state: 'REGISTERED', bank, refund: 0 };
  }
  if (details && details.refundedAmount > 0) {
    // Alfa can report a zero remaining deposit after a single full refund.
    // Require the matching successful operation in addition to the totals.
    const operations = refundOperations.safeParse(s.refunds);
    if (
      s.refunds !== undefined &&
      (!operations.success ||
        operations.data.reduce((sum, operation) => sum + operation.amount, 0) !==
          details.refundedAmount)
    )
      return null;
    const confirmedNetRefund =
      details.depositedAmount === 0 &&
      details.refundedAmount === amountMinor &&
      details.approvedAmount === amountMinor &&
      details.totalAmount === amountMinor &&
      operations.success &&
      operations.data.length === 1;
    if (
      s.orderStatus === 4 &&
      (s.actionCode === 0 || s.actionCode === '0') &&
      details.paymentState === 'REFUNDED' &&
      (details.depositedAmount === amountMinor || confirmedNetRefund) &&
      details.refundedAmount <= amountMinor &&
      details.refundedAmount >= row.refunded_minor
    )
      return { state: 'REFUND_OBSERVED', bank, refund: details.refundedAmount };
    return null;
  }
  if (row.refunded_minor > 0) return null;
  if (
    s.orderStatus === 2 &&
    (s.actionCode === 0 || s.actionCode === '0') &&
    details?.paymentState === 'DEPOSITED' &&
    details.depositedAmount === amountMinor &&
    details.refundedAmount === 0
  )
    return { state: 'WAITING_FOR_RECEIPT', bank, refund: 0 };
  if (row.state === 'WAITING_FOR_RECEIPT') return null;
  if (
    (s.orderStatus === 3 || s.orderStatus === 6) &&
    details &&
    details.depositedAmount === 0 &&
    details.refundedAmount === 0 &&
    details.approvedAmount === 0
  )
    return { state: s.orderStatus === 6 ? 'DECLINE_OBSERVED' : 'CANCEL_OBSERVED', bank, refund: 0 };
  return null;
}

export type Shop = z.infer<typeof inspection>;
type Income = ReturnType<typeof income>;
export const itemName = 'Подарочный сертификат PadlHub';
const fiscalInputs = z
  .object({ inn: z.string().regex(/^\d{12}$/), email: z.string().email().max(254) })
  .strict();
export function income(
  s: Shop,
  order: string,
  values: unknown,
  amountMinor: number,
  allowPreset = false,
) {
  const value = (allowPreset ? saleAmount : amount).parse(amountMinor) / 100;
  const { inn, email } = fiscalInputs.parse(values);
  if (hash(inn) !== s.profile.innSha) throw new Error('SELLER_MISMATCH');
  return {
    Inn: inn,
    Type: 'Income',
    InvoiceId: order.replaceAll('-', ''),
    CustomerReceipt: {
      Items: [
        {
          Label: itemName,
          Price: value,
          Quantity: '1',
          Amount: value,
          UnitCode: 0,
          Method: 3,
          Object: 10,
          Vat: null,
        },
      ],
      Email: email,
      TaxationSystem: 1,
      IsInternetPayment: true,
      CalculationPlace: 'https://padlhub.ru/giftcard',
      Amounts: { Electronic: value },
    },
  };
}
export const id = z.string().regex(/^[0-9a-f]{32}$/);
export const accepted = z.object({
  Success: z.literal(true),
  Message: z.literal('Queued'),
  Model: z.object({ Id: id, ErrorCode: z.literal(0) }),
});
const fiscalNumber = digits.refine((v) => /[1-9]/.test(v));
export function compareDocument(raw: unknown, s: Shop, expected: Income, receipt: string) {
  const cr = expected.CustomerReceipt;
  const item = cr.Items[0]!;
  const parsed = z
    .object({
      Success: z.literal(true),
      Model: z.object({
        Email: z.literal(cr.Email),
        TaxationSystem: z.literal(cr.TaxationSystem),
        IsBso: z.literal(false),
        Amounts: z
          .object({
            Electronic: z.literal(item.Amount),
            Cash: z.literal(0).optional(),
            Sum: z.literal(item.Amount).optional(),
            AdvancePayment: z.literal(0).optional(),
            Credit: z.literal(0).optional(),
            Provision: z.literal(0).optional(),
          })
          .strict(),
        Items: z
          .array(
            z.object({
              Label: z.literal(item.Label),
              Price: z.literal(item.Amount),
              Amount: z.literal(item.Amount),
              Quantity: z.union([z.literal('1'), z.literal(1)]),
              Method: z.literal(3),
              Object: z.literal(10),
              Vat: z.null(),
            }),
          )
          .length(1),
        AdditionalData: z.object({
          Id: z.literal(receipt),
          OrganizationInn: z.literal(expected.Inn),
          InvoiceId: z.literal(expected.InvoiceId),
          CalculationPlace: z.literal(cr.CalculationPlace),
          DeviceNumber: z.literal(s.device),
          RegNumber: z.literal(s.reg),
          FiscalNumber: z.literal(s.fn),
          Amount: z.literal(item.Amount),
          Type: z.literal('Income'),
          DocumentNumber: fiscalNumber,
          FiscalSign: fiscalNumber,
        }),
      }),
    })
    .safeParse(raw);
  if (!parsed.success) return null;
  const doc = parsed.data.Model.AdditionalData;
  return { fd: doc.DocumentNumber, fp: doc.FiscalSign };
}
