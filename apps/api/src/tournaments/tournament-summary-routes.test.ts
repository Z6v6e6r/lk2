import {
  LegacyTournamentSummaryAdapter,
  type PublicTournamentSummary,
} from '@phub/legacy-games-adapter';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { registerTournamentSummaryRoutes } from './tournament-summary-routes.js';

describe('public tournament summary routes', () => {
  it('shows only a current assignment after avatar resolution on list and detail, with a reversible fallback', async () => {
    const app = Fastify({ logger: false });
    const day = '2027-01-03';
    const projection = {
      schema: 'viva-organizer-display-v1',
      date: day,
      items: [
        {
          id: 'b1f3aaed-1caf-46db-8978-a35454f38c5a',
          startsAt: '2027-01-02T21:15:00.000Z',
          displayName: 'Анна-Мария Тестовая',
        },
      ],
    };
    const source = new LegacyTournamentSummaryAdapter({
      fetchImplementation: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json([
            {
              id: 'viva-tournament-display-fixture-188',
              name: 'Synthetic tournament',
              rawStatus: 'REGISTRATION',
              startsAt: '2027-01-03T00:15:00+03:00',
              endsAt: '2027-01-03T01:15:00+03:00',
              trainerName: 'Тренер',
              trainerId: 'synthetic-trainer',
              trainerAvatarUrl: 'https://example.test/coach.webp',
              maxPlayers: 8,
              participantsCount: 1,
            },
          ]),
        )
        .mockResolvedValueOnce(Response.json(projection))
        .mockResolvedValueOnce(Response.json(projection))
        .mockResolvedValueOnce(Response.json({ ...projection, items: [] }))
        .mockRejectedValueOnce(new Error('offline')),
    });
    registerTournamentSummaryRoutes(app, { source, publicTenantHandlers: [] });
    const root = '/public/api/v1/local-padel/tournaments';
    const range = '?dateFrom=2027-01-03&dateTo=2027-01-04';
    const detail = root + '/' + projection.items[0]!.id;
    const [original] = await source.readDate(day);
    const assigned = {
      ...original,
      organizer: { displayName: 'Анна-Мария Тестовая', avatarUrl: null },
    };
    const fallback = {
      ...original,
      organizer: { displayName: 'Тренер', avatarUrl: detail + '/organizer-avatar' },
    };
    const list = await app.inject({ url: root + range });
    expect(list.json()).toEqual({ items: [assigned] });
    expect(list.headers['cache-control']).toContain('no-store');
    const card = await app.inject({ url: detail + range });
    expect(card.json()).toEqual(assigned);
    expect(card.headers['cache-control']).toContain('no-store');
    expect((await app.inject({ url: root + range })).json()).toEqual({ items: [fallback] });
    expect((await app.inject({ url: detail + range })).json()).toEqual(fallback);
    expect(original?.organizer).toEqual({ displayName: 'Тренер', avatarUrl: null });
    await app.close();
  });

  it('returns only bounded summary DTOs for a date range', async () => {
    const app = Fastify({ logger: false });
    const sourceUrl = 'https://media.example/private-organizer-photo';
    const readDate = vi.fn().mockResolvedValue([
      {
        id: '99999999-9999-4999-8999-999999999999',
        title: 'Воскресный Мексикано',
        format: 'Мексикано',
        startsAt: '2026-07-26T16:00:00.000Z',
        endsAt: '2026-07-26T18:00:00.000Z',
        venue: 'Селигерская',
        trainerName: 'Кирилл Твердохлеб',
        levelRange: { from: 'D+', to: 'C' },
        organizer: { displayName: 'Кирилл Твердохлеб', avatarUrl: null },
        capacity: { total: 16, registered: 12, open: 4, waitlist: 0 },
        status: 'REGISTRATION',
        route: '/tournaments?event=99999999-9999-4999-8999-999999999999',
      },
    ]);
    const readAvatarSource = vi.fn().mockReturnValue(sourceUrl);
    const avatarMedia = {
      read: vi.fn().mockResolvedValue({
        body: Buffer.from('webp-organizer'),
        etag: '"organizer-etag"',
      }),
    };
    registerTournamentSummaryRoutes(app, {
      source: { readDate, readAvatarSource },
      avatarMedia,
      publicTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/public/api/v1/local-padel/tournaments?dateFrom=2026-07-26&dateTo=2026-07-27',
    });

    expect(response.statusCode).toBe(200);
    expect(readDate).toHaveBeenCalledOnce();
    const payload = response.json<{
      items: readonly {
        title: string;
        organizer: { avatarUrl: string } | null;
      }[];
    }>();
    expect(payload.items[0]?.title).toBe('Воскресный Мексикано');
    expect(payload.items[0]?.organizer?.avatarUrl).toBe(
      '/public/api/v1/local-padel/tournaments/99999999-9999-4999-8999-999999999999/organizer-avatar',
    );
    expect(response.body).not.toMatch(/phone|participants|trainerAvatarUrl|media\.example/);

    const avatarResponse = await app.inject({
      method: 'GET',
      url: '/public/api/v1/local-padel/tournaments/99999999-9999-4999-8999-999999999999/organizer-avatar',
    });
    expect(avatarResponse.statusCode).toBe(200);
    expect(avatarResponse.headers['content-type']).toBe('image/webp');
    expect(avatarResponse.headers.etag).toBe('"organizer-etag"');
    expect(avatarResponse.body).toBe('webp-organizer');
    expect(avatarMedia.read).toHaveBeenCalledWith({
      cacheKey: 'tournament:99999999-9999-4999-8999-999999999999',
      sourceUrl,
    });
    await app.close();
  });

  it('rejects unbounded schedule ranges before contacting the source', async () => {
    const app = Fastify({ logger: false });
    const readDate = vi.fn();
    registerTournamentSummaryRoutes(app, {
      source: { readDate },
      publicTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/public/api/v1/local-padel/tournaments?dateFrom=2026-07-01&dateTo=2026-08-01',
    });

    expect(response.statusCode).toBe(400);
    expect(readDate).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns one tournament and stops after the batch that contains it', async () => {
    const app = Fastify({ logger: false });
    const summaryId = '99999999-9999-4999-8999-999999999999';
    const summary: PublicTournamentSummary = {
      id: summaryId,
      title: 'Падел Завтрак Турнир',
      format: 'Мексикано',
      startsAt: '2026-07-27T07:00:00.000Z',
      endsAt: '2026-07-27T09:00:00.000Z',
      venue: 'Корт 1',
      trainerName: null,
      levelRange: { from: 'D+', to: 'C' },
      organizer: { displayName: 'Организатор', avatarUrl: null },
      capacity: { total: 16, registered: 12, open: 4, waitlist: 0 },
      status: 'REGISTRATION',
      route: `/tournaments?event=${summaryId}`,
    };
    const readDate = vi.fn((date: string) =>
      Promise.resolve(date === '2026-07-27' ? [summary] : []),
    );
    const readAvatarSource = vi.fn().mockReturnValue('https://media.example/private-photo');
    registerTournamentSummaryRoutes(app, {
      source: { readDate, readAvatarSource },
      publicTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: `/public/api/v1/local-padel/tournaments/${summaryId}?dateFrom=2026-07-26&dateTo=2026-08-05`,
    });

    expect(response.statusCode).toBe(200);
    expect(readDate).toHaveBeenCalledTimes(2);
    expect(readDate).toHaveBeenNthCalledWith(1, '2026-07-26');
    expect(readDate).toHaveBeenNthCalledWith(2, '2026-07-27');
    expect(readDate).not.toHaveBeenCalledWith('2026-07-28');
    expect(response.json()).toMatchObject({
      id: summaryId,
      title: 'Падел Завтрак Турнир',
      organizer: {
        avatarUrl: `/public/api/v1/local-padel/tournaments/${summaryId}/organizer-avatar`,
      },
    });
    expect(response.body).not.toMatch(/media\.example|phone|participants|viva/i);
    await app.close();
  });

  it('returns not found only after checking the bounded date range', async () => {
    const app = Fastify({ logger: false });
    const readDate = vi.fn().mockResolvedValue([]);
    registerTournamentSummaryRoutes(app, {
      source: { readDate },
      publicTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/public/api/v1/local-padel/tournaments/99999999-9999-4999-8999-999999999999?dateFrom=2026-07-26&dateTo=2026-07-29',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'TOURNAMENT_NOT_FOUND' });
    expect(readDate).toHaveBeenCalledTimes(3);
    await app.close();
  });

  it('rejects external tournament identifiers before contacting the source', async () => {
    const app = Fastify({ logger: false });
    const readDate = vi.fn();
    registerTournamentSummaryRoutes(app, {
      source: { readDate },
      publicTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/public/api/v1/local-padel/tournaments/viva_123?dateFrom=2026-07-26&dateTo=2026-07-27',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'TOURNAMENT_NOT_FOUND' });
    expect(readDate).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns a private safe roster for one tournament', async () => {
    const app = Fastify({ logger: false });
    const readParticipants = vi.fn().mockResolvedValue({
      items: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          displayName: 'Анна Иванова',
          level: 'D+',
          avatarUrl: null,
        },
      ],
      refreshedAt: '2026-08-01T11:00:00.000Z',
    });
    registerTournamentSummaryRoutes(app, {
      source: { readDate: vi.fn(), readParticipants },
      publicTenantHandlers: [],
      authenticatedTenantHandlers: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/user/api/v1/local-padel/tournaments/99999999-9999-4999-8999-999999999999/participants',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const payload = response.json<{ items: { displayName: string }[] }>();
    expect(payload.items[0]?.displayName).toBe('Анна Иванова');
    expect(response.body).not.toMatch(/phone|booking|viva/i);
    await app.close();
  });
});
it('pages dense days without duplicates and rejects a shifted continuation', async () => {
  const app = Fastify({ logger: false });
  const events = Array.from({ length: 109 }, (_, index) => ({
    id: String(index).padStart(3, '0'),
    startsAt: '2026-12-27T13:00:00Z',
    capacity: { open: 0 },
  }));
  const readDate = vi.fn().mockImplementation(() => Promise.resolve([...events, events[0]]));
  registerTournamentSummaryRoutes(app, { source: { readDate }, publicTenantHandlers: [] });
  const url =
    '/public/api/v1/local-padel/tournaments?dateFrom=2026-12-27&dateTo=2026-12-28&limit=50';
  const get = (cursor?: string) =>
    app.inject({
      method: 'GET',
      url: url + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    });
  type Page = { items: { id: string }[]; nextCursor?: string };
  const first = (await get()).json<Page>();
  const second = (await get(first.nextCursor)).json<Page>();
  const last = (await get(second.nextCursor)).json<Page>();
  expect([...first.items, ...second.items, ...last.items].map((i) => i.id)).toEqual(
    events.map((i) => i.id),
  );
  expect(last.nextCursor).toBeUndefined();
  events.shift();
  expect((await get(first.nextCursor)).statusCode).toBe(400);
  await app.close();
});
it('retries the failed date only and keeps persistent failures explicit', async () => {
  const app = Fastify({ logger: false });
  const readDate = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue([]);
  registerTournamentSummaryRoutes(app, { source: { readDate }, publicTenantHandlers: [] });
  const url =
    '/public/api/v1/local-padel/tournaments?dateFrom=2026-12-12&dateTo=2026-12-28&limit=50';
  expect((await app.inject({ url })).statusCode).toBe(200);
  expect(readDate).toHaveBeenCalledTimes(17);
  readDate.mockRejectedValue(new Error('offline'));
  expect((await app.inject({ url })).statusCode).toBe(503);
  await app.close();
});
