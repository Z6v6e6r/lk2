import { z } from 'zod';

export const storefrontAmounts = [500000, 1000000, 1500000, 2000000, 3000000, 5000000] as const;
export const storefrontCustomAmountMinimumMinor = 79_000;
const amount = z.number().int().min(storefrontCustomAmountMinimumMinor).max(100000000);

// Retained for the static checkout. Only a published preset may go below the custom floor.
export const controlDenomination = 10000;
const saleAmount = z.number().int().min(1000).max(100000000);

export function parseGiftAmount(value: string) {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return undefined;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return amount.safeParse(minor).data;
}

export function normalizeSenderPhone(value: string) {
  const phone = value.replace(/[ ()-]/g, '');
  if (/^[78]\d{10}$/.test(phone)) return '+7' + phone.slice(1);
  return phone;
}

const documentUrl = z
  .string()
  .max(512)
  .regex(/^https:\/\/padlhub\.ru\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*(?:\.pdf)?\/?$/);
const version = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((v) => !/^pending$/i.test(v));
export const storefrontDocuments = z
  .strictObject({
    seller: version,
    offerUrl: documentUrl,
    privacyUrl: documentUrl,
    offerVersion: version,
    privacyVersion: version,
  })
  .refine((v) => v.offerUrl.replace(/\/$/, '') !== v.privacyUrl.replace(/\/$/, ''));

const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/\p{L}/u)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const email = z.string().trim().toLowerCase().email().max(254);
export const storefrontOrder = z
  .strictObject({
    catalogId: z.uuid(),
    designId: z.uuid(),
    denominationId: z.uuid().optional(),
    customAmountMinor: amount.optional(),
    buyerEmail: email,
    senderName: name,
    senderPhone: z.string().regex(/^\+7\d{10}$/),
    recipientName: name,
    recipientEmail: email,
    sendToRecipient: z.literal(true).optional(),
    message: z.string().trim().max(500),
    documents: storefrontDocuments,
    publicOfferAccepted: z.literal(true),
    personalDataPolicyAccepted: z.literal(true),
  })
  .refine((v) => (v.denominationId === undefined) !== (v.customAmountMinor === undefined));

export type StorefrontOrder = z.infer<typeof storefrontOrder>;

const uuid = z.uuid();
export const storefrontCatalog = z
  .strictObject({
    id: uuid,
    title: z.string().trim().min(1).max(160).optional(),
    documents: storefrontDocuments,
    designs: z
      .array(
        z.strictObject({
          id: uuid,
          key: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
          title: z.string().trim().min(1).max(120),
          alt: z.string().min(1).max(180),
          imageUrl: z
            .string()
            .regex(/^\/public\/api\/v1\/[a-z0-9-]+\/gift-certificate-media\/[0-9a-f-]{36}$/),
          amountXPercent: z.number().min(0).max(100),
          amountYPercent: z.number().min(0).max(100),
        }),
      )
      .min(1)
      .max(20),
    denominations: z
      .array(z.strictObject({ id: uuid, amountMinor: saleAmount, currency: z.literal('RUB') }))
      .min(1)
      .max(21),
  })
  .refine(
    (v) =>
      new Set(v.designs.map((d) => d.id)).size === v.designs.length &&
      new Set(v.designs.map((d) => d.key)).size === v.designs.length &&
      new Set(v.denominations.map((d) => d.id)).size === v.denominations.length &&
      new Set(v.denominations.map((d) => d.amountMinor)).size === v.denominations.length &&
      (v.denominations.length <= 20 ||
        v.denominations.some((d) => d.amountMinor === controlDenomination)),
  );
export type StorefrontCatalog = z.infer<typeof storefrontCatalog>;

// Exact destinations used by the ffc terminal. No normalization or extra parameters.
const alfaForm = z
  .strictObject({ orderId: uuid, formUrl: z.string().max(1500) })
  .refine(
    ({ orderId, formUrl }) =>
      orderId === orderId.toLowerCase() &&
      [
        'https://pay.alfabank.ru/payment/merchants/ffc/pay.html?mdOrder=',
        'https://pay.alfabank.ru/payment/merchants/ffc/payment_ru.html?mdOrder=',
        'https://paysecurepayment.com/payment/merchants/ecom2/payment_ru.html?mdOrder=',
      ].some((prefix) => formUrl === prefix + orderId),
  );

export const previewMediaType = 'application/vnd.padlhub.gift-preview+json';
const previewDesign = z.strictObject({
  id: uuid,
  amountXPercent: z.number().min(0).max(100),
  amountYPercent: z.number().min(0).max(100),
});
const base = { id: uuid, amountMinor: saleAmount, currency: z.literal('RUB') };
const receipt = z.enum(['PENDING', 'VERIFIED']);
export const storefrontStatus = z.discriminatedUnion('status', [
  z.strictObject({
    ...base,
    design: previewDesign.optional(),
    status: z.literal('PENDING'),
    form: alfaForm.nullable(),
  }),
  z.strictObject({ ...base, status: z.enum(['CANCELLED', 'FAILED', 'HELD']) }),
  z.strictObject({ ...base, status: z.literal('PAID'), design: previewDesign.optional(), receipt }),
  z.strictObject({
    ...base,
    status: z.literal('READY'),
    receipt,
    preview: previewDesign
      .extend({
        code: z.string().regex(/^PhuL02-[A-Z0-9]{6}$/),
        x: z.number().min(0).max(85),
        y: z.number().min(0).max(93),
      })
      .optional(),
    bothAddresses: z.boolean().optional(),
    delivery: z.enum(['PENDING', 'SENT', 'FAILED', 'UNKNOWN']),
  }),
]);
export type StorefrontStatus = z.infer<typeof storefrontStatus>;
