import { describe, expect, it, vi } from 'vitest';
import { LegacyTournamentSummaryAdapter } from './index.js';

const fixture = {
  id: 'viva-tournament-display-fixture-188',
  name: 'Synthetic tournament',
  trainerName: 'Тренер',
  rawStatus: 'REGISTRATION',
  isPublic: true,
  startsAt: '2027-01-03T00:15:00+03:00',
  endsAt: '2027-01-03T01:15:00+03:00',
  maxPlayers: 8,
  participantsCount: 1,
};
const assigned = {
  id: 'b1f3aaed-1caf-46db-8978-a35454f38c5a',
  startsAt: '2027-01-02T21:15:00.000Z',
  displayName: 'Анна-Мария Тестовая',
};
const projection = {
  schema: 'viva-organizer-display-v1',
  date: '2027-01-03',
  items: [assigned],
};

describe('approved Viva organizer display projection', () => {
  it('uses the existing id and Moscow day without passing identity or caching a name', async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([fixture]))
      .mockResolvedValueOnce(Response.json(projection))
      .mockResolvedValueOnce(
        Response.json({ ...projection, items: [{ ...assigned, displayName: "O’Нил Д'Арк" }] }),
      )
      .mockResolvedValueOnce(Response.json({ ...projection, items: [] }));
    const adapter = new LegacyTournamentSummaryAdapter({ fetchImplementation });
    const items = await adapter.readDate(projection.date);
    expect(items[0]).toMatchObject({ id: assigned.id, startsAt: assigned.startsAt });
    expect(await adapter.readOrganizerDisplays(items)).toEqual(
      new Map([[assigned.id, assigned.displayName]]),
    );
    const [url, options] = fetchImplementation.mock.calls[1]!;
    expect(url instanceof URL ? url.href : undefined).toBe(
      'https://padlhub.su/api/tournaments?date=2027-01-03&projection=viva-organizer-display-v1',
    );
    expect(options).toEqual({
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: expect.any(AbortSignal) as unknown,
    });
    expect((await adapter.readOrganizerDisplays(items)).get(assigned.id)).toBe("O’Нил Д'Арк");
    expect(await adapter.readOrganizerDisplays(items)).toEqual(new Map());
    expect((await adapter.readDate(projection.date))[0]?.organizer?.displayName).toBe('Тренер');
    expect(fetchImplementation).toHaveBeenCalledTimes(4);
  });

  it.each([
    '',
    ' Тест',
    'Тест ',
    'А  Б',
    'А--Б',
    'x@y',
    'https://x',
    'Тест1',
    'А\nБ',
    'а\u200dб',
    'а\ufe0f',
    'И\u0306',
    'Я'.repeat(121),
    '𐐀'.repeat(61),
  ])('rejects invalid public name (%#)', async (displayName) => {
    const adapter = new LegacyTournamentSummaryAdapter({
      fetchImplementation: () =>
        Promise.resolve(Response.json({ ...projection, items: [{ ...assigned, displayName }] })),
    });
    expect(await adapter.readOrganizerDisplays([assigned])).toEqual(new Map());
  });

  it.each(
    [
      [fixture],
      { ...projection, date: '2027-01-02' },
      { ...projection, schema: 'v2' },
      { ...projection, extra: true },
      { ...projection, items: [null] },
      { ...projection, items: [{ ...assigned, profileId: 'other' }] },
      { ...projection, items: [assigned, { ...assigned, displayName: 'Другое' }] },
      { ...projection, items: [{ ...assigned, startsAt: '2027-01-02T21:16:00.000Z' }] },
      { ...projection, items: [{ ...assigned, startsAt: fixture.startsAt }] },
      { ...projection, items: [{ ...assigned, id: '5d62055b-9710-4661-9bd4-ce9f253dab57' }] },
      { ...projection, items: [assigned, ...Array<null>(500).fill(null)] },
    ].map((body) => ({ body })),
  )('fails closed on old, malformed, ambiguous or mismatched data (%#)', async ({ body }) => {
    const adapter = new LegacyTournamentSummaryAdapter({
      fetchImplementation: () => Promise.resolve(Response.json(body)),
    });
    expect(await adapter.readOrganizerDisplays([assigned])).toEqual(new Map());
  });

  it('limits names by UTF-16 length, keeps valid peers and ignores ambiguous input', async () => {
    const valid = { ...assigned, displayName: '𐐀'.repeat(60) };
    const invalid = {
      ...assigned,
      id: '5d62055b-9710-4661-9bd4-ce9f253dab57',
      displayName: '@User',
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...projection, items: [valid, invalid] }));
    const adapter = new LegacyTournamentSummaryAdapter({ fetchImplementation });
    expect(await adapter.readOrganizerDisplays([valid, invalid])).toEqual(
      new Map([[valid.id, valid.displayName]]),
    );
    expect(
      await adapter.readOrganizerDisplays([
        valid,
        { ...valid, startsAt: '2027-01-02T21:16:00.000Z' },
      ]),
    ).toEqual(new Map());
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it('stops on the configured deadline without retry, logging user data or reopening a stale name', async () => {
    const onMetric = vi.fn();
    const fetchImplementation = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise((_, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new Error('private response')));
        }),
    );
    const adapter = new LegacyTournamentSummaryAdapter({
      fetchImplementation,
      onMetric,
      timeoutMs: 20,
    });
    expect(await adapter.readOrganizerDisplays([assigned])).toEqual(new Map());
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(onMetric).toHaveBeenCalledExactlyOnceWith({
      operation: 'organizer_display',
      outcome: 'failure',
      durationMs: expect.any(Number) as unknown,
    });
  });

  it('keeps schedule health independent from projection failures and enforces streamed byte limits', async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(projection))
      .mockResolvedValueOnce(Response.json([]));
    const adapter = new LegacyTournamentSummaryAdapter({
      fetchImplementation,
      maxResponseBytes: 50,
      circuitFailureThreshold: 1,
    });
    expect(await adapter.readOrganizerDisplays([assigned])).toEqual(new Map());
    expect(await adapter.readOrganizerDisplays([assigned])).toEqual(new Map());
    expect(await adapter.readDate(projection.date)).toEqual([]);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('bounds distinct dates and active requests under one deadline, and omits empty pages', async () => {
    let inFlight = 0,
      maximum = 0;
    const fetchImplementation = vi.fn<typeof fetch>(async (url) => {
      maximum = Math.max(maximum, ++inFlight);
      await Promise.resolve();
      inFlight--;
      return Response.json({
        ...projection,
        date: url instanceof URL ? url.searchParams.get('date') : undefined,
        items: [],
      });
    });
    const adapter = new LegacyTournamentSummaryAdapter({ fetchImplementation });
    expect(await adapter.readOrganizerDisplays([])).toEqual(new Map());
    expect(fetchImplementation).not.toHaveBeenCalled();
    const items = Array.from({ length: 40 }, (_, i) => ({
      id: assigned.id.slice(0, -2) + i.toString().padStart(2, '0'),
      startsAt: new Date(
        Date.parse(assigned.startsAt) + Math.floor(i / 2) * 86400000,
      ).toISOString(),
    }));
    await adapter.readOrganizerDisplays(items);
    expect(fetchImplementation).toHaveBeenCalledTimes(16);
    expect(maximum).toBeLessThanOrEqual(3);
    expect(new Set(fetchImplementation.mock.calls.map(([, options]) => options?.signal)).size).toBe(
      1,
    );
  });
});
