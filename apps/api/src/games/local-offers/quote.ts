import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { AdminApiComponents, InternalApiComponents, components } from '@phub/api-contracts';
import { currentSaleProtection } from './protection.js';

type Schedule = AdminApiComponents['schemas']['GameSaleSchedule'];
type Protection = InternalApiComponents['schemas']['GameSaleProtection'];
type Offer = components['schemas']['GameSaleOffer'];
type Range = { startsAt: string; endsAt: string };
type Rate = {
  dayType: 'weekday' | 'weekend';
  fromMinute: number;
  untilMinute: number;
  hourlyMinor: number;
  priceVersion: number;
};

// Supplied only by the approved test window, independently of the catalog.
// Never infer a station or a pricing rule from the displayed amount or name.
const revision = z.int().positive().max(2147483647);
const registryId = z
  .uuid()
  .toLowerCase()
  .refine((value) => !value.startsWith('00000000-0000-0000-0000-'));
export const yasenevoStation = z.strictObject({
  tenantId: registryId,
  stationId: registryId,
});
export const yasenevoTariff = yasenevoStation.extend({
  confirmed: z.literal(true),
  serviceId: registryId,
  serviceVersion: revision,
  termsVersion: revision,
  priceVersion: revision,
  day: z.iso.date(),
  confirmedAt: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
  rates: z
    .array(
      z.strictObject({
        dayType: z.enum(['weekday', 'weekend']),
        fromMinute: z.int().min(0).max(1439),
        untilMinute: z.int().min(1).max(1440),
        hourlyMinor: z.int().min(1).max(10_000_000),
        priceVersion: revision,
      }),
    )
    .min(1)
    .max(2880),
});

/** A single server-owned version for one court. Do not mix in cached prices or client times. */
export interface OfferSnapshot {
  tenantId: string;
  schedule: Schedule;
  protection: Protection;
  mappingVersion: number;
  sellerDisplayName: string;
  termsVersion: number;
  validUntil: string;
  rates: readonly Rate[];
  occupied: readonly Range[];
  closures: readonly Range[];
  opens: number;
  closes: number;
  step: number;
  minLead: number;
  buffer: number;
  rights: 'eligible' | 'unsupported' | 'unresolved';
}
interface PriceLine {
  minutes: number;
  hourlyMinor: number;
}
export type LocalOfferResult =
  | { ok: true; offer: Offer; lines: PriceLine[] }
  | {
      ok: false;
      code:
        | 'SALE_SLOT_UNAVAILABLE'
        | 'SALE_PRICE_CHANGED'
        | 'SALE_RIGHT_UNSUPPORTED'
        | 'SALE_PROTECTION_UNVERIFIED'
        | 'SALE_QUOTE_EXPIRED';
    };

const minute = 60_000;
const isList = (value: unknown): boolean => Array.isArray(value);
function epoch(s: string) {
  // Date.parse alone normalizes impossible dates instead of refusing them.
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      s,
    )
  )
    return NaN;
  const day = s.slice(0, 10);
  if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)
    return NaN;
  return Date.parse(s);
}
const integer = (n: number, min: number, max: number) =>
  Number.isSafeInteger(n) && n >= min && n <= max;
const uuid = (id: string) =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) &&
  !/^0{8}(?:-0{4}){3}-0{12}$/.test(id);
const version = (n: number) => integer(n, 1, 2147483647);
const label = (s: string, limit: number) =>
  typeof s === 'string' && s.trim().length > 0 && s.length <= limit;

function clock(timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });
  return (ms: number) => {
    const fields = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]));
    return {
      day: [fields.year, fields.month, fields.day].join('-'),
      minute: Number(fields.hour) * 60 + Number(fields.minute),
      dayType: fields.weekday === 'Sat' || fields.weekday === 'Sun' ? 'weekend' : 'weekday',
    };
  };
}

function price(
  rates: readonly Rate[],
  dayType: string,
  start: number,
  end: number,
  version: number,
) {
  const lines: PriceLine[] = [];
  let total = 0;
  for (let cursor = start; cursor < end;) {
    const matching = rates.filter(
      (r) => r.dayType === dayType && r.fromMinute <= cursor && r.untilMinute > cursor,
    );
    if (matching.length !== 1) return null;
    const rate = matching[0]!;
    if (
      rate.priceVersion !== version ||
      !integer(rate.hourlyMinor, 1, 10_000_000) ||
      !integer(rate.fromMinute, 0, 1439) ||
      !integer(rate.untilMinute, 1, 1440)
    )
      return null;
    const stop = Math.min(end, rate.untilMinute);
    if (rates.some((r) => r.dayType === dayType && r.fromMinute > cursor && r.fromMinute < stop))
      return null;
    const minutes = stop - cursor;
    lines.push({ minutes, hourlyMinor: rate.hourlyMinor });
    total += rate.hourlyMinor * minutes;
    cursor = stop;
  }
  // Round once across the whole interval so boundaries cannot accumulate rounding errors.
  return { amountMinor: Math.round(total / 60), lines };
}

/** Offers do not reserve space. L06 must revalidate capacity and the proof inside its transaction. */
export function quoteLocalGame(
  snapshot: OfferSnapshot,
  day: string,
  requested: Range,
  now: number,
  approved?: z.infer<typeof yasenevoTariff>,
): LocalOfferResult {
  const { schedule: s, protection: p, buffer } = snapshot;
  const closed = { ok: false, code: 'SALE_SLOT_UNAVAILABLE' } as const;
  if (snapshot.rights !== 'eligible') return { ok: false, code: 'SALE_RIGHT_UNSUPPORTED' };
  const from = epoch(requested.startsAt),
    to = epoch(requested.endsAt);
  const duration = (to - from) / minute;
  if (
    !integer(now, 0, Number.MAX_SAFE_INTEGER) ||
    !s ||
    !p ||
    !isList(s.slots) ||
    !isList(snapshot.rates) ||
    !isList(snapshot.occupied) ||
    !isList(snapshot.closures) ||
    !label(snapshot.sellerDisplayName, 200) ||
    !label(s.timeZone, 64) ||
    !version(snapshot.termsVersion) ||
    !version(s.serviceVersion) ||
    ![s.serviceId, s.categoryId, s.directionId].every(uuid) ||
    !Number.isFinite(from) ||
    from % minute !== 0 ||
    ![60, 90, 120].includes(duration) ||
    !integer(snapshot.step, 1, 1440) ||
    !integer(buffer, 0, 1440) ||
    !integer(snapshot.minLead, 0, 1440) ||
    !integer(snapshot.opens, 0, 1439) ||
    !integer(snapshot.closes, 1, 1440) ||
    from - now < snapshot.minLead * minute ||
    from <= now
  )
    return closed;
  const slots = s.slots.filter((q) => epoch(q.startsAt) === from && epoch(q.endsAt) === to);
  if (slots.length !== 1) return closed;
  const slot = slots[0]!;
  if (
    s.mode !== 'PREBLOCKED' ||
    p.protectionMode !== 'PREBLOCKED' ||
    p.protectionState !== 'VERIFIED' ||
    ![snapshot.tenantId, s.stationId, s.courtId, p.evidenceId].every(uuid) ||
    !version(s.poolVersion) ||
    !version(snapshot.mappingVersion) ||
    !integer(s.expectedVersion, 0, 2147483647) ||
    !integer(p.expectedVersion, 0, 2147483647) ||
    p.tenantId !== snapshot.tenantId ||
    p.stationId !== s.stationId ||
    p.courtId !== s.courtId ||
    p.poolVersion !== s.poolVersion ||
    p.mappingVersion !== snapshot.mappingVersion ||
    !(
      epoch(p.startsAt) <= from &&
      epoch(p.endsAt) >= to + buffer * minute &&
      currentSaleProtection(epoch(p.verifiedAt), epoch(p.validUntil), now)
    )
  ) {
    return { ok: false, code: 'SALE_PROTECTION_UNVERIFIED' };
  }
  const deadline = Math.min(
    epoch(snapshot.validUntil),
    epoch(p.validUntil),
    from - snapshot.minLead * minute,
  );
  if (!(deadline > now)) return { ok: false, code: 'SALE_QUOTE_EXPIRED' };
  let begin, last;
  try {
    const local = clock(s.timeZone);
    begin = local(from);
    last = local(to - minute);
  } catch {
    return closed;
  }
  if (
    begin.day !== day ||
    last.day !== day ||
    last.minute + 1 - begin.minute !== duration ||
    begin.minute < snapshot.opens ||
    last.minute + 1 + buffer > snapshot.closes ||
    (begin.minute - snapshot.opens) % snapshot.step !== 0
  )
    return closed;
  for (const busy of [...snapshot.occupied, ...snapshot.closures]) {
    const a = epoch(busy.startsAt),
      b = epoch(busy.endsAt);
    if (!(a < b) || (a < to + buffer * minute && b + buffer * minute > from)) return closed;
  }
  const result = price(
    snapshot.rates,
    begin.dayType,
    begin.minute,
    begin.minute + duration,
    slot.priceVersion,
  );
  if (approved !== undefined) {
    const checked = yasenevoTariff.safeParse(approved);
    if (!checked.success || !result) return { ok: false, code: 'SALE_PRICE_CHANGED' };
    const plan = checked.data;
    const startRate = result.lines[0];
    if (
      !startRate ||
      plan.tenantId !== snapshot.tenantId ||
      plan.stationId !== s.stationId ||
      plan.serviceId !== s.serviceId ||
      plan.serviceVersion !== s.serviceVersion ||
      plan.termsVersion !== snapshot.termsVersion ||
      plan.priceVersion !== slot.priceVersion ||
      plan.day !== day ||
      s.timeZone !== 'Europe/Moscow' ||
      !(epoch(plan.confirmedAt) <= now && epoch(plan.validUntil) >= to) ||
      !plan.rates.every(
        (r) => r.priceVersion === plan.priceVersion && r.fromMinute < r.untilMinute,
      ) ||
      !isDeepStrictEqual(plan.rates, snapshot.rates)
    )
      return { ok: false, code: 'SALE_PRICE_CHANGED' };
    // price() must first prove continuous, unambiguous coverage for every
    // minute. Only the billing basis changes, including at a lower next rate.
    result.lines = [{ minutes: duration, hourlyMinor: startRate.hourlyMinor }];
    result.amountMinor = Math.round((startRate.hourlyMinor * duration) / 60);
  }
  if (
    !result ||
    !version(slot.priceVersion) ||
    slot.currency !== 'RUB' ||
    result.amountMinor !== slot.amountMinor ||
    !integer(result.amountMinor, 1, 10_000_000)
  )
    return { ok: false, code: 'SALE_PRICE_CHANGED' };
  return {
    ok: true,
    lines: result.lines,
    offer: {
      saleScope: 'NEW_SALE_PREBLOCKED',
      quoteId: randomUUID(),
      stationId: s.stationId,
      courtId: s.courtId,
      serviceId: s.serviceId,
      serviceVersion: s.serviceVersion,
      termsVersion: snapshot.termsVersion,
      timeZone: s.timeZone,
      sellerDisplayName: snapshot.sellerDisplayName,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      amountMinor: result.amountMinor,
      priceVersion: slot.priceVersion,
      currency: 'RUB',
      expiresAt: new Date(deadline).toISOString(),
    },
  };
}

export function acceptsOffer(
  offer: Offer,
  consent: Pick<
    components['schemas']['GameSaleCreate'],
    'quoteId' | 'acceptedAmountMinor' | 'termsVersion'
  >,
  now: number,
) {
  return (
    integer(now, 0, Number.MAX_SAFE_INTEGER) &&
    offer.saleScope === 'NEW_SALE_PREBLOCKED' &&
    offer.currency === 'RUB' &&
    [offer.quoteId, offer.stationId, offer.courtId, offer.serviceId].every(uuid) &&
    [offer.termsVersion, offer.serviceVersion, offer.priceVersion].every(version) &&
    label(offer.sellerDisplayName, 200) &&
    label(offer.timeZone, 64) &&
    integer(offer.amountMinor, 1, 10_000_000) &&
    epoch(offer.expiresAt) <= epoch(offer.startsAt) &&
    epoch(offer.startsAt) < epoch(offer.endsAt) &&
    offer.quoteId === consent.quoteId &&
    offer.termsVersion === consent.termsVersion &&
    offer.amountMinor === consent.acceptedAmountMinor &&
    now < epoch(offer.expiresAt)
  );
}
