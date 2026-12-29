import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cardChannel, customerLevel, entitlementCode } from './customer-card.js';

const uuid = z.uuid().regex(/^[0-9a-f-]+$/);
const date = z.iso.datetime({ precision: 3 });
const integer = z.int().min(0).max(1000000);
const revision = z.int().positive().max(2147483647);
const amount = z.int().min(0).max(10000000000);
const ref = (prefix: string) => z.string().regex(new RegExp('^(?:' + prefix + ')-[0-9]{1,9}$'));
const base = {
  tenant: uuid,
  station: uuid,
  userId: uuid,
  sourceId: uuid,
  id: uuid,
  revision,
  origin: z.enum(['LK2', 'CUP', 'LUNDA', 'VIVA']),
  channel: cardChannel,
  occurredAt: date,
  checkedAt: date,
  operationId: uuid.nullable(),
};
const player = z.enum(['PLAYER', 'BENEFICIARY']);
const activity = z
  .strictObject({
    service: z.enum(['RENTAL', 'PERSONAL', 'GROUP', 'GAME', 'TOURNAMENT']),
    session: ref('G|GAME|GROUP|S|TRN|RENT'),
    court: ref('C'),
    start: date,
    end: date,
    capacity: integer.min(1),
    occupied: integer,
    courtState: z.enum(['HELD', 'RELEASED']),
    state: z.enum(['CONFIRMED', 'WAITLIST', 'CANCEL_PENDING', 'CANCELLED', 'MOVED']),
    attendance: z.enum(['UNKNOWN', 'ATTENDED', 'NO_SHOW', 'RESTORED', 'REVERSED']),
    movedFrom: date.nullable(),
  })
  .refine(
    (a) =>
      a.start < a.end &&
      a.occupied <= a.capacity &&
      (a.occupied === 0 || a.courtState === 'HELD') &&
      (!['CONFIRMED', 'CANCEL_PENDING', 'MOVED'].includes(a.state) || a.occupied > 0) &&
      (a.movedFrom === null ? a.state !== 'MOVED' : a.movedFrom !== a.start) &&
      (!['WAITLIST', 'CANCELLED'].includes(a.state) ||
        ['UNKNOWN', 'REVERSED'].includes(a.attendance)),
  );

const rating = z.number().min(0).max(1000000).nullable();
const sport = z.strictObject({
  result: z.enum(['WIN', 'LOSS', 'DRAW', 'VOID', 'NOT_RECORDED']),
  score: z
    .string()
    .regex(/^\d{1,2}-\d{1,2}( \d{1,2}-\d{1,2}){0,4}$/)
    .nullable(),
  before: customerLevel.nullable(),
  after: customerLevel,
  ratingBefore: rating,
  ratingAfter: rating,
  actor: z.enum(['COACH', 'PLAYER', 'ADMIN', 'SYSTEM']),
  basis: z.enum(['GAME', 'ASSESSMENT', 'CORRECTION', 'IMPORT']),
  deliveredAt: date.nullable(),
});
const quote = z.strictObject({
  ref: ref('Q'),
  start: date,
  baseMinor: amount,
  priceMinor: amount.nullable(),
  code: z.enum([
    'ACTIVE_SERVICES_LIMIT_REACHED',
    'DISCOUNT_APPLIED',
    'FROZEN',
    'OUTSIDE_CONTRACT',
    'NO_FREE_VISITS',
    'SOURCE_UNKNOWN',
  ]),
});
const rights = z.strictObject({
  product: entitlementCode,
  version: revision,
  validFrom: date,
  validUntil: date,
  // Optional owner attestation for this specific period. Absence is not a negative answer.
  renewed: z.boolean().optional(),
  total: integer,
  spent: integer,
  restored: integer,
  reserved: integer,
  limit: integer.min(1),
  frozen: z.boolean(),
  balanceMode: z.enum(['BEFORE_RESERVES', 'AFTER_RESERVES', 'UNKNOWN']),
  balance: integer.nullable(),
  // Source provides the exact revisions used, not a reconstruction from today's bookings.
  bookings: z.array(z.strictObject({ id: uuid, revision })).max(32),
  outside: integer,
  quote: quote.nullable(),
});
const seller = z.enum(['PADLHUB', 'LUNDA']);
const commerce = { seller, accountId: uuid, participant: z.literal('PAYER') };
const order = z
  .strictObject({
    beneficiary: z.enum(['SELF', 'OTHER']),
    service: z.enum(['ISSUED', 'PENDING', 'MISSING', 'REVOKED']),
    certificate: ref('GC').nullable(),
    lines: z
      .array(
        z
          .strictObject({
            ref: ref('I'),
            priceMinor: amount,
            discountMinor: amount,
          })
          .refine((line) => line.discountMinor <= line.priceMinor),
      )
      .min(1)
      .max(24),
    reconciled: z.boolean(),
  })
  .refine((x) => new Set(x.lines.map((l) => l.ref)).size === x.lines.length);
export const journeyMoney = z
  .strictObject({
    type: z.enum(['CAPTURE', 'REFUND', 'UNKNOWN', 'DECLINED']),
    attempt: ref('TRY'),
    amountMinor: amount.min(1).nullable(),
    receipt: ref('RC').nullable(),
    payment: ref('P').nullable(),
  })
  .refine((x) => (x.type === 'REFUND') === (x.payment !== null));

const schema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('ACTIVITY'),
    ref: ref('B|TRN'),
    participant: player,
    data: activity,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('SPORT'),
    ref: ref('L|GAME|TRN'),
    participant: z.literal('PLAYER'),
    data: sport,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('RIGHT'),
    ref: ref('A|SUB'),
    participant: z.enum(['PLAYER', 'BENEFICIARY', 'LOGIN_ACTOR']),
    data: rights,
  }),
  z.strictObject({
    ...base,
    ...commerce,
    kind: z.literal('ORDER'),
    ref: ref('Z|ORDER|ORD'),
    data: order,
  }),
  z.strictObject({
    ...base,
    ...commerce,
    kind: z.literal('MONEY'),
    ref: ref('P|R|TRY'),
    revision: z.literal(1),
    operationId: uuid,
    data: journeyMoney,
  }),
]);
export type JourneyFact = z.infer<typeof schema>;
export type Right = Extract<JourneyFact, { kind: 'RIGHT' }>;
export type Money = Extract<JourneyFact, { kind: 'MONEY' }>;
export type Order = Extract<JourneyFact, { kind: 'ORDER' }>;

export function explainRight(d: Right['data']) {
  const used = d.bookings.length + d.outside;
  const free =
    d.balance === null ? null : d.balance - (d.balanceMode === 'BEFORE_RESERVES' ? d.reserved : 0);
  const at = d.quote?.start;
  const code =
    free === null
      ? 'SOURCE_UNKNOWN'
      : d.frozen
        ? 'FROZEN'
        : at && (at < d.validFrom || at >= d.validUntil)
          ? 'OUTSIDE_CONTRACT'
          : used >= d.limit
            ? 'ACTIVE_SERVICES_LIMIT_REACHED'
            : free === 0
              ? 'NO_FREE_VISITS'
              : 'DISCOUNT_APPLIED';
  return { used, free, code };
}

function valid(f: JourneyFact) {
  if (f.occurredAt > f.checkedAt || Date.parse(f.checkedAt) > Date.now() + 60000) return false;
  if (f.origin === 'VIVA' && f.kind !== 'RIGHT' && f.kind !== 'SPORT') return false;
  if (f.kind === 'MONEY' || f.kind === 'ORDER') {
    if ((f.origin === 'LUNDA') !== (f.seller === 'LUNDA')) return false;
    if (f.kind === 'MONEY')
      return f.ref.startsWith(
        f.data.type === 'REFUND' ? 'R-' : f.data.type === 'CAPTURE' ? 'P-' : 'TRY-',
      );
    return true;
  }
  if (f.kind === 'SPORT')
    return (
      !f.data.deliveredAt ||
      (f.occurredAt <= f.data.deliveredAt && f.data.deliveredAt <= f.checkedAt)
    );
  if (f.kind === 'ACTIVITY') return f.data.attendance === 'UNKNOWN' || f.data.start <= f.checkedAt;
  const d = f.data,
    q = d.quote;
  const { code, free } = explainRight(d);
  if (
    d.validFrom >= d.validUntil ||
    d.restored > d.spent ||
    (d.balanceMode === 'UNKNOWN') !== (d.balance === null) ||
    new Set(d.bookings.map((b) => b.id)).size !== d.bookings.length ||
    (free !== null && (free < 0 || free !== d.total - d.spent + d.restored - d.reserved))
  )
    return false;
  if (!q) return f.operationId === null;
  if (!f.operationId || q.start <= f.occurredAt || q.code !== code) return false;
  if (code === 'SOURCE_UNKNOWN') return q.priceMinor === null;
  return (
    q.priceMinor !== null &&
    (code === 'DISCOUNT_APPLIED' ? q.priceMinor < q.baseMinor : q.priceMinor === q.baseMinor)
  );
}

export function parseJourneyFact(input: unknown): JourneyFact {
  const result = schema.safeParse(input);
  if (!result.success || !valid(result.data)) throw new Error('CUSTOMER_JOURNEY_INVALID');
  return result.data;
}

export function hashCustomerJourneyFact(input: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(parseJourneyFact(input)))
    .digest('hex');
}
