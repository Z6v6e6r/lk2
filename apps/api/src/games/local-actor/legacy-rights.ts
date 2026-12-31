import { z } from 'zod';

import { assertLocalGameActor, type LocalGameActor } from './local-actor.js';

const instant = z.iso.datetime({ offset: true });
const interval = z.strictObject({
  intervalId: z.uuid(),
  stationId: z.uuid(),
  serviceId: z.uuid(),
  serviceVersion: z.number().int().positive(),
  startsAt: instant,
  timeZone: z.string().regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/),
});
const scope = interval.extend({ tenantId: z.uuid(), userId: z.uuid() });
const balance = z.number().int().nonnegative();
const issuedRight = z.strictObject({
  instanceId: z.uuid(),
  issuedPolicyVersion: z.number().int().positive(),
  applicability: z.enum(['applicable', 'not_applicable', 'unknown']),
  expiresOn: z.union([z.iso.date(), instant]).nullable(),
  product: z.discriminatedUnion('variant', [
    z.strictObject({ variant: z.literal('BY_VISITS'), visitsLeft: balance }),
    z.strictObject({ variant: z.literal('BY_TIME'), availableMinutes: balance }),
    z.strictObject({ variant: z.literal('BY_DURATION'), availableDays: balance.nullable() }),
    z.strictObject({ variant: z.literal('BY_UNITS'), unitsLeft: balance }),
    z.strictObject({
      variant: z.literal('CERTIFICATE'),
      amountMinor: balance,
      currency: z.literal('RUB'),
    }),
    z.strictObject({ variant: z.literal('RESIDENCY') }),
  ]),
});
const snapshot = z.strictObject({
  scope,
  complete: z.literal(true),
  observedAt: instant,
  expiresAt: instant,
  rights: z.array(issuedRight),
});

export type SaleRightScope = z.infer<typeof scope>;
export type LegacyRightsSnapshot = z.infer<typeof snapshot>;
/** Trusted read only. The owner resolves the local identity, applicability and
 * the issued contract revision, including an explicit empty inventory for a new
 * local user. Missing delegation is never proof that the inventory is empty.
 */
export type ReadLegacyRights = (target: Readonly<SaleRightScope>) => Promise<unknown>;

function dayAt(value: string, formatter: Intl.DateTimeFormat): string {
  // Date-only expiry is an inclusive local calendar day. A UTC suffix would
  // shift its date at stations east of UTC.
  if (value.length === 10) return value;
  const parts = formatter.formatToParts(new Date(value));
  const field = (name: string) => parts.find((part) => part.type === name)?.value;
  return [field('year'), field('month'), field('day')].join('-');
}

function summarize(right: z.infer<typeof issuedRight>, formatter: Intl.DateTimeFormat) {
  const product = right.product;
  const base = {
    instanceId: right.instanceId,
    issuedPolicyVersion: right.issuedPolicyVersion,
    applicability: right.applicability,
    validThrough: right.expiresOn === null ? null : dayAt(right.expiresOn, formatter),
  };
  switch (product.variant) {
    case 'BY_VISITS':
      return { ...base, unit: 'visits', remaining: product.visitsLeft } as const;
    case 'BY_TIME':
      return { ...base, unit: 'minutes', remaining: product.availableMinutes } as const;
    case 'BY_DURATION':
      return { ...base, unit: 'days', remaining: product.availableDays } as const;
    case 'BY_UNITS':
      return { ...base, unit: 'units', remaining: product.unitsLeft } as const;
    case 'CERTIFICATE':
      return { ...base, unit: 'rub_minor', remaining: product.amountMinor } as const;
    case 'RESIDENCY':
      return { ...base, unit: 'residency', remaining: null } as const;
  }
}

export type LegacyRightsDecision =
  | { readonly route: 'review' }
  | {
      readonly route: 'legacy' | 'local';
      readonly rights: readonly ReturnType<typeof summarize>[];
      readonly expiresAt: string;
    };

/** Before displaying a quote and again before consent. No debit or writes.
 * A local route only clears the legacy-rights gate. It never sets a price.
 */
export async function readSaleRights(
  actor: LocalGameActor,
  sale: z.infer<typeof interval>,
  read: ReadLegacyRights,
): Promise<LegacyRightsDecision> {
  assertLocalGameActor(actor);
  const input = interval.safeParse(sale);
  if (!input.success) return { route: 'review' };
  const target = Object.freeze({ ...input.data, tenantId: actor.tenantId, userId: actor.userId });
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: target.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const data = snapshot.parse(await read(target));
    assertLocalGameActor(actor);
    const now = Date.now();
    const keys = Object.keys(target) as (keyof SaleRightScope)[];
    if (
      keys.some((key) => target[key] !== data.scope[key]) ||
      !(Date.parse(data.observedAt) <= now && now < Date.parse(data.expiresAt))
    ) {
      return { route: 'review' };
    }
    const ids = new Set<string>();
    const localStart = dayAt(target.startsAt, formatter);
    const rights = [];
    let applicable = false;
    for (const right of data.rights) {
      const id = right.instanceId.toLowerCase();
      if (ids.has(id) || right.applicability === 'unknown') return { route: 'review' };
      ids.add(id);
      const item = summarize(right, formatter);
      if (right.applicability === 'applicable') {
        if (
          right.expiresOn !== null &&
          (right.expiresOn.length === 10
            ? item.validThrough! < localStart
            : Date.parse(right.expiresOn) <= Date.parse(target.startsAt))
        )
          return { route: 'review' };
        applicable = true;
      }
      rights.push(item);
    }
    return { route: applicable ? 'legacy' : 'local', rights, expiresAt: data.expiresAt };
  } catch {
    return { route: 'review' };
  }
}
