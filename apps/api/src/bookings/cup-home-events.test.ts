import { afterEach, describe, expect, it, vi } from 'vitest';
import { CupHomeEvents, missingHomeSchedule } from './cup-home-events.js';

const input = {
  tenantId: 'tenant-1',
  tenantKey: 'local-padel',
  dates: ['2026-07-17'],
  preview: false,
  correlationId: 'request-1',
};
const stamp = Date.parse('2026-07-17T10:00:00Z');
const exercise = {
  id: 'private-exercise',
  timeFrom: '2026-07-17T11:00:00Z',
  timeTo: '2026-07-17T12:00:00Z',
  type: { id: '605', name: 'Групповая тренировка уровень D' },
  studio: { id: 'internal-station', name: 'Клуб' },
  freePlaces: 3,
  maxClientsCount: 4,
};
const payload = {
  tenant: 'local-padel',
  version: 1,
  from: '2026-07-17',
  to: '2026-07-17',
  generatedAt: stamp,
  days: [{ date: '2026-07-17', refreshedAt: stamp, exercises: [exercise] }],
  tournamentsAvailable: true,
  tournaments: [
    {
      id: 'private-tournament',
      status: 'REGISTRATION',
      name: 'Кубок',
      startsAt: exercise.timeFrom,
      endsAt: exercise.timeTo,
      maxPlayers: 8,
      participantsCount: 4,
    },
  ],
};
const fakeToken = 'a'.repeat(32);
afterEach(() => {
  vi.useRealTimers();
});
describe('CUP home range', () => {
  it('coalesces requests, isolates tenants and keeps previews independent of network', async () => {
    vi.useFakeTimers().setSystemTime(stamp);
    const transport = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(payload)));
    const source = new CupHomeEvents(fakeToken, vi.fn(), transport);
    expect(await source.read({ ...input, preview: true })).toBe(missingHomeSchedule);
    expect(await source.read({ ...input, tenantKey: 'other' })).toBe(missingHomeSchedule);
    expect(await new CupHomeEvents(undefined, vi.fn(), transport).read(input)).toBe(
      missingHomeSchedule,
    );
    expect(transport).not.toHaveBeenCalled();
    const [page, other] = await Promise.all([source.read(input), source.read(input)]);
    expect(page).toBe(other);
    expect(transport).toHaveBeenCalledOnce();
    expect((transport.mock.calls[0]?.[0] as URL).href).toBe(
      'https://padlhub.su/api/internal/home-events?tenant=local-padel&from=2026-07-17&to=2026-07-17',
    );
    expect(transport.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      headers: { 'X-Cup-Home-Events-Token': fakeToken, 'X-Correlation-ID': 'request-1' },
    });
    expect(page.incomplete).toBe(false);
    expect(page.activities).toHaveLength(1);
    expect(page.tournaments).toHaveLength(1);
    expect(JSON.stringify(page)).not.toMatch(/private-|internal-station/);
    expect(await source.read({ ...input, preview: true })).toBe(page);
    expect(await source.read({ ...input, preview: true, tenantId: 'another' })).toBe(
      missingHomeSchedule,
    );
    vi.setSystemTime(stamp + 16_000);
    expect(await source.read({ ...input, preview: true })).toBe(missingHomeSchedule);
  });

  it('rejects mismatched, truncated and out-of-scope responses and recovers after the breaker', async () => {
    vi.useFakeTimers().setSystemTime(stamp);
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...payload, tenant: 'other' }))
      .mockResolvedValueOnce(
        Response.json({ ...payload, days: [{ ...payload.days[0], date: '2026-07-18' }] }),
      )
      .mockResolvedValueOnce(Response.json(payload, { headers: { 'content-length': '9999999' } }))
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ...payload, generatedAt: Date.now() })),
      );
    const source = new CupHomeEvents(fakeToken, vi.fn(), transport);
    for (let i = 0; i < 4; i++) expect(await source.read(input)).toBe(missingHomeSchedule);
    expect(transport).toHaveBeenCalledTimes(3);
    vi.setSystemTime(stamp + 31_000);
    expect((await source.read(input)).activities).toHaveLength(1);
  });

  it('keeps usable events but marks dropped rows incomplete and refuses partial HTTP data', async () => {
    vi.useFakeTimers().setSystemTime(stamp);
    const partial = new CupHomeEvents(fakeToken, vi.fn(), () =>
      Promise.resolve(Response.json(payload, { status: 206 })),
    );
    expect(await partial.read(input)).toBe(missingHomeSchedule);
    for (const extra of [
      { tournaments: [...payload.tournaments, { ...payload.tournaments[0], endsAt: null }] },
      { days: [{ ...payload.days[0], exercises: [exercise, { id: 'broken' }] }] },
    ]) {
      const client = new CupHomeEvents(fakeToken, vi.fn(), () =>
        Promise.resolve(Response.json({ ...payload, ...extra })),
      );
      const page = await client.read(input);
      expect(page.incomplete).toBe(true);
      expect(page.activities).toHaveLength(1);
      expect(page.tournaments).toHaveLength(1);
    }
  });

  it('preserves a public split session and the eligibility labels extracted by CUP', async () => {
    vi.useFakeTimers().setSystemTime(stamp);
    const split = { ...exercise, type: { name: 'Сплит' }, name: 'B+' };
    const response = { ...payload, days: [{ ...payload.days[0], exercises: [split] }] };
    const source = new CupHomeEvents(fakeToken, vi.fn(), () =>
      Promise.resolve(Response.json(response)),
    );
    expect((await source.read(input)).activities[0]?.levelRange).toEqual({ from: 'B+', to: 'B+' });
  });
  it('distinguishes a missing or expired schedule from an authoritative empty day', async () => {
    vi.useFakeTimers().setSystemTime(stamp);
    for (const [days, incomplete] of [
      [[], true],
      [[{ ...payload.days[0], refreshedAt: stamp - 600_000 }], true],
      [[{ ...payload.days[0], exercises: [] }], false],
    ] as const) {
      const source = new CupHomeEvents(fakeToken, vi.fn(), () =>
        Promise.resolve(Response.json({ ...payload, days })),
      );
      const page = await source.read(input);
      expect(page.incomplete).toBe(incomplete);
      expect(page.activities).toHaveLength(0);
      expect(page.tournaments).toHaveLength(1);
    }
  });
});
