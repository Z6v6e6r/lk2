import { z } from 'zod';
import { type Bank, observation, saleAmount, uuid } from './providers.js';

// The signed request cannot be replayed as an order registration (disjoint strict schemas).
export const declineRequest = z.strictObject({
  action: z.literal('decline'),
  tenantId: uuid,
  orderId: uuid,
  bankId: uuid,
  amountMinor: saleAmount,
});
export type DeclineRequest = z.infer<typeof declineRequest>;
export const declineCode = z
  .number()
  .int()
  .min(-999999)
  .max(999999)
  .refine((n) => n !== 0 && n !== -100);
const decline = z.object({
  actionCode: z
    .union([
      z
        .string()
        .regex(/^-?[1-9]\d{0,5}$/)
        .transform(Number),
      z.number(),
    ])
    .pipe(declineCode),
  paymentAmountInfo: z.object({ paymentState: z.literal('DECLINED') }),
});

// Bound diagnostic traffic independently of reconciliation. No customer data or raw replies cached.
export function declineReader(bank: Bank) {
  const recent = new Map<string, { until: number; code: number | null }>();
  const pending = new Map<string, Promise<number | null>>();
  let starts: number[] = [];
  let failures = 0;
  let pauseUntil = 0;
  async function lookup(input: DeclineRequest) {
    const raw = await bank(
      'getOrderStatusExtended.do',
      new URLSearchParams({ orderId: input.bankId, language: 'ru' }),
    );
    const result = observation(
      {
        order_id: input.orderId,
        bank_id: input.bankId,
        attempt_id: input.orderId,
        state: 'REGISTERED',
        refunded_minor: 0,
      },
      raw,
      input.amountMinor,
    );
    const parsed = decline.safeParse(raw);
    return result?.state === 'DECLINE_OBSERVED' && parsed.success ? parsed.data.actionCode : null;
  }
  return async (input: DeclineRequest) => {
    const key = [input.tenantId, input.orderId, input.bankId, input.amountMinor].join('/');
    const cached = recent.get(key);
    if (cached && cached.until > Date.now()) return cached.code;
    const active = pending.get(key);
    if (active) return active;
    const now = Date.now();
    if (pending.size >= 2 || now < pauseUntil) return null;
    starts = starts.filter((at) => now - at < 60000);
    if (starts.length >= 20) return null;
    starts.push(now);
    const job = lookup(input)
      .then((code) => {
        failures = 0;
        if (code === null) console.warn('GIFT04_DECLINE_UNVERIFIED');
        return code;
      })
      .catch(() => {
        if (++failures >= 3) {
          pauseUntil = Date.now() + 60000;
          console.warn('GIFT04_DECLINE_PAUSED');
        } else console.warn('GIFT04_DECLINE_UNAVAILABLE');
        return null;
      });
    pending.set(key, job);
    try {
      const code = await job;
      recent.delete(key);
      if (recent.size >= 256) recent.delete(recent.keys().next().value!);
      recent.set(key, { code, until: Date.now() + (code === null ? 60000 : 3600000) });
      return code;
    } finally {
      pending.delete(key);
    }
  };
}
