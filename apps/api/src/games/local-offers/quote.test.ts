import { describe, expect, it } from 'vitest';
import examples from '../../../../../packages/api-contracts/src/fixtures/game-sales-v1.json';
import { acceptsOffer, quoteLocalGame, type OfferSnapshot } from './quote.js';

const day = '2030-01-16';
const now = Date.parse(examples.protection.verifiedAt);
const slot = examples.schedule.slots[0]!;
const at = (hhmm: string) => day + 'T' + hhmm + ':00+03:00';
const sample: OfferSnapshot = {
  tenantId: examples.profile.tenantId,
  termsVersion: 1,
  sellerDisplayName: examples.offer.sellerDisplayName,
  mappingVersion: 1,
  schedule: { ...examples.schedule, mode: 'PREBLOCKED', slots: [{ ...slot, currency: 'RUB' }] },
  protection: { ...examples.protection, protectionMode: 'PREBLOCKED', protectionState: 'VERIFIED' },
  validUntil: examples.protection.validUntil,
  opens: 480,
  closes: 1380,
  step: 30,
  minLead: 30,
  buffer: 0,
  rights: 'eligible',
  occupied: [],
  closures: [],
  rates: [
    {
      dayType: 'weekday',
      fromMinute: 480,
      untilMinute: 1140,
      hourlyMinor: 500000,
      priceVersion: 2,
    },
    {
      dayType: 'weekday',
      fromMinute: 1140,
      untilMinute: 1380,
      hourlyMinor: 600000,
      priceVersion: 2,
    },
  ],
};
const run = (patch: Partial<OfferSnapshot> = {}) =>
  quoteLocalGame({ ...sample, ...patch }, day, slot, now);

describe('server-side preblocked court offer', () => {
  it('refuses an inflated isolation lifetime even while the quote itself expires sooner', () => {
    const lifetime = (ms: number) => ({
      ...sample.protection,
      validUntil: new Date(now + ms).toISOString(),
    });
    expect(run({ protection: lifetime(300_000) }).ok).toBe(true);
    for (const ms of [300_001, 900_000]) {
      expect(run({ protection: lifetime(ms) })).toEqual({
        ok: false,
        code: 'SALE_PROTECTION_UNVERIFIED',
      });
    }
  });
  it('refuses incomplete versions, missing evidence and impossible civil timestamps', () => {
    const missing = undefined as unknown as number;
    for (const patch of [
      { protection: { ...sample.protection, evidenceId: '' } },
      { mappingVersion: missing, protection: { ...sample.protection, mappingVersion: missing } },
      { termsVersion: 0 },
      { sellerDisplayName: '  ' },
      { protection: { ...sample.protection, validUntil: '2030-02-31T12:00:00Z' } },
      { protection: { ...sample.protection, verifiedAt: '2030-01-15T00:00:00' } },
      { schedule: { ...sample.schedule, serviceId: '' } },
      {
        protection: { ...sample.protection, courtId: '' },
        schedule: { ...sample.schedule, courtId: '' },
      },
    ])
      expect(run(patch).ok).toBe(false);
  });
  it('does not trust matching consent to legitimize a malformed or legacy offer', () => {
    const result = run();
    if (!result.ok) throw Error(result.code);
    for (const patch of [
      { saleScope: 'LEGACY' },
      { currency: 'USD' },
      { amountMinor: -1 },
      { amountMinor: 10_000_001 },
      { termsVersion: 0 },
      { quoteId: '' },
      { sellerDisplayName: ' ' },
      { expiresAt: '2030-02-31T12:00:00Z' },
    ]) {
      const offer = { ...result.offer, ...patch } as typeof result.offer;
      const consent = { ...offer, acceptedAmountMinor: offer.amountMinor };
      expect(acceptsOffer(offer, consent, now)).toBe(false);
    }
  });
  it('prices a 90-minute intersection once, with exact consent until the first deadline', () => {
    const r = run();
    expect(r.ok).toBe(true);
    if (!r.ok) throw Error(r.code);
    expect(r.offer.amountMinor).toBe(800000);
    expect(r.lines.map((l) => l.minutes)).toEqual([60, 30]);
    const consent = { ...examples.create, quoteId: r.offer.quoteId };
    expect(acceptsOffer(r.offer, consent, now)).toBe(true);
    expect(acceptsOffer(r.offer, { ...consent, acceptedAmountMinor: 1 }, now)).toBe(false);
    expect(acceptsOffer(r.offer, { ...consent, termsVersion: 2 }, now)).toBe(false);
    expect(acceptsOffer(r.offer, consent, Date.parse(r.offer.expiresAt))).toBe(false);
    expect(Object.keys(r.offer).sort()).toEqual(Object.keys(examples.offer).sort());
  });
  it.each([60, 90, 120])('quotes weekend tariff for %i minutes using the local day', (duration) => {
    const startsAt = '2030-01-19T18:00:00+03:00',
      endsAt = new Date(Date.parse(startsAt) + duration * 60000).toISOString();
    const entry = { ...sample.schedule.slots[0]!, startsAt, endsAt, amountMinor: duration * 10000 };
    const s: OfferSnapshot = {
      ...sample,
      schedule: { ...sample.schedule, slots: [entry] },
      protection: { ...sample.protection, startsAt, endsAt },
      rates: [
        ...sample.rates,
        {
          dayType: 'weekend',
          fromMinute: 480,
          untilMinute: 1380,
          priceVersion: 2,
          hourlyMinor: 600000,
        },
      ],
    };
    expect(quoteLocalGame(s, '2030-01-19', entry, now)).toMatchObject({
      ok: true,
      offer: { amountMinor: duration * 10000 },
    });
    expect(quoteLocalGame(s, '2030-01-18', entry, now).ok).toBe(false);
  });
  it('rejects overlaps including the intervention buffer, but not adjacent intervals', () => {
    const adjacent = { startsAt: at('19:30'), endsAt: at('20:30') };
    expect(run({ occupied: [adjacent] }).ok).toBe(true);
    expect(
      run({
        occupied: [adjacent],
        buffer: 10,
        protection: { ...sample.protection, endsAt: at('22:00') },
      }).ok,
    ).toBe(false);
    expect(run({ occupied: [{ ...adjacent, startsAt: at('19:00') }] }).ok).toBe(false);
    expect(run({ closures: [slot] }).ok).toBe(false);
    expect(run({ occupied: [{ ...adjacent, startsAt: 'invalid' }] }).ok).toBe(false);
  });
  it('rejects ambiguous rates, missing coverage and inconsistent publication', () => {
    for (const rates of [
      sample.rates.slice(0, 1),
      [...sample.rates, { ...sample.rates[0]!, fromMinute: 1100 }],
      sample.rates.map((r) => ({ ...r, priceVersion: 4 })),
      sample.rates.map((r) => ({ ...r, hourlyMinor: 1 })),
    ]) {
      expect(run({ rates })).toEqual({ ok: false, code: 'SALE_PRICE_CHANGED' });
    }
    expect(
      run({
        schedule: {
          ...sample.schedule,
          slots: [...sample.schedule.slots, ...sample.schedule.slots],
        },
      }).ok,
    ).toBe(false);
  });
  it('rejects stale, foreign or mismatched proofs, unsupported rights and closed times', () => {
    for (const patch of [
      { tenantId: 'different' },
      { mappingVersion: 9 },
      { protection: { ...sample.protection, protectionState: 'LOST' as const } },
      { protection: { ...sample.protection, validUntil: new Date(now).toISOString() } },
      { protection: { ...sample.protection, courtId: examples.offer.stationId } },
      { protection: { ...sample.protection, endsAt: at('19:00') } },
    ]) {
      expect(run(patch)).toMatchObject({ ok: false, code: 'SALE_PROTECTION_UNVERIFIED' });
    }
    expect(run({ rights: 'unresolved' })).toMatchObject({
      ok: false,
      code: 'SALE_RIGHT_UNSUPPORTED',
    });
    expect(run({ validUntil: new Date(now).toISOString() })).toMatchObject({
      ok: false,
      code: 'SALE_QUOTE_EXPIRED',
    });
    expect(run({ closes: 1140 }).ok).toBe(false);
    expect(run({ opens: 485 }).ok).toBe(false);
    expect(run({ schedule: { ...sample.schedule, timeZone: 'Not/AZone' } }).ok).toBe(false);
  });
});

describe('approved Yasenevo tariff for a single Moscow day', () => {
  const plan = {
    confirmed: true as const,
    tenantId: sample.tenantId,
    stationId: sample.schedule.stationId,
    serviceId: sample.schedule.serviceId,
    serviceVersion: sample.schedule.serviceVersion,
    termsVersion: sample.termsVersion,
    priceVersion: slot.priceVersion,
    day,
    confirmedAt: new Date(now).toISOString(),
    validUntil: at('23:00'),
    rates: [...sample.rates],
  };
  const entry = { ...slot, currency: 'RUB' as const, amountMinor: 750000 };
  const matched = { ...sample, schedule: { ...sample.schedule, slots: [entry] } };
  it('charges only the starting rate, but still verifies the entire interval and published amount', () => {
    const quote = quoteLocalGame(matched, day, entry, now, plan);
    expect(quote).toMatchObject({
      ok: true,
      offer: { amountMinor: 750000 },
      lines: [{ minutes: 90, hourlyMinor: 500000 }],
    });
    expect(quoteLocalGame(matched, day, entry, now)).toEqual({
      ok: false,
      code: 'SALE_PRICE_CHANGED',
    });
    expect(quoteLocalGame(sample, day, entry, now, plan)).toEqual({
      ok: false,
      code: 'SALE_PRICE_CHANGED',
    });
    const lower = plan.rates.map((row, i) => (i === 1 ? { ...row, hourlyMinor: 300000 } : row));
    expect(
      quoteLocalGame({ ...matched, rates: lower }, day, entry, now, { ...plan, rates: lower }),
    ).toMatchObject({ ok: true, offer: { amountMinor: 750000 } });
    for (const rates of [
      lower.slice(0, 1),
      [...lower, lower[1]!],
      lower.map((v, i) => (i === 1 ? { ...v, priceVersion: 3 } : v)),
    ]) {
      expect(quoteLocalGame({ ...matched, rates }, day, entry, now, { ...plan, rates })).toEqual({
        ok: false,
        code: 'SALE_PRICE_CHANGED',
      });
    }
  });
  it('rejects a stale approval or substituted grid even for the same amount', () => {
    for (const patch of [
      { tenantId: slot.startsAt },
      { stationId: sample.schedule.courtId },
      { serviceId: sample.schedule.directionId },
      { serviceVersion: plan.serviceVersion + 1 },
      { termsVersion: plan.termsVersion + 1 },
      { priceVersion: plan.priceVersion + 1 },
      { day: '2030-01-17' },
      { confirmedAt: new Date(now + 1).toISOString() },
      { validUntil: at('19:29') },
      { rates: plan.rates.map((r, i) => (i === 1 ? { ...r, hourlyMinor: 600001 } : r)) },
    ]) {
      expect(quoteLocalGame(matched, day, entry, now, { ...plan, ...patch })).toEqual({
        ok: false,
        code: 'SALE_PRICE_CHANGED',
      });
    }
  });
});
