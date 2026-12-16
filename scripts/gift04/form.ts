import { z } from 'zod';

const reply = z.object({
  errorCode: z.union([z.literal('0'), z.literal(0)]).optional(),
  orderId: z
    .string()
    .uuid()
    .refine((id) => id === id.toLowerCase()),
  formUrl: z.string().max(1500),
});

// Each entry binds a host to its own template. These are form destinations,
// never API hosts. Compare the raw string before any URL normalization.
export function acceptedAlfaForm(input: unknown, merchant: string) {
  if (!/^[a-z0-9_-]{2,40}$/.test(merchant)) return null;
  const prefixes = [
    'https://pay.alfabank.ru/payment/merchants/' + merchant + '/pay.html?mdOrder=',
    'https://pay.alfabank.ru/payment/merchants/' + merchant + '/payment_ru.html?mdOrder=',
    'https://paysecurepayment.com/payment/merchants/ecom2/payment_ru.html?mdOrder=',
  ];

  const result = reply.safeParse(input);
  if (!result.success) return null;
  const { orderId, formUrl } = result.data;
  if (
    !prefixes.some(
      (prefix) => formUrl.startsWith(prefix) && formUrl.slice(prefix.length) === orderId,
    )
  )
    return null;
  return { orderId, formUrl };
}
