import { describe, expect, it, vi } from 'vitest';

import {
  LegacyGamesPublicAdapter,
  LegacyTournamentResultAdapter,
  LegacyTournamentSummaryAdapter,
  localVivaExerciseAssociationId,
  localVivaProfileAssociationId,
  testing,
} from './index.js';

function phoneGameDocument(organizer: Record<string, unknown>) {
  return {
    id: 'legacy-game-phone',
    status: 'PAID',
    organizer: { id: 'viewer-profile', name: 'Анна', ...organizer },
    participants: [{ id: 'viewer-profile', name: 'Анна', status: 'PAID' }],
    settings: { isPrivate: false, ratingGame: false },
    metadata: { gameFormat: 'doubles' },
    booking: {
      studioId: 'station',
      studioName: 'Терехово',
      timeFromIso: '2026-07-20T09:00:00+03:00',
      timeToIso: '2026-07-20T10:00:00+03:00',
    },
  };
}

describe('legacy games adapter', () => {
  it('checks even the second participant and late matches, rejects partial and malformed LK1 data', async () => {
    const input = {
      phoneE164: '+79990000001',
      providerClientId: '11111111-1111-4111-8111-111111111111',
    };
    const person = { phone: input.phoneE164, id: input.providerClientId };
    const game = { organizer: person, participants: [] };
    const check = (games: unknown[], more: Record<string, unknown> = {}) =>
      new LegacyGamesPublicAdapter({
        fetchImplementation: () =>
          Promise.resolve(
            Response.json({
              identityFiltered: true,
              offset: 0,
              hasMore: false,
              total: games.length,
              games,
              ...more,
            }),
          ),
      }).checkRecoveryRoster(input);
    expect(await check([])).toBe('CLEAR');
    expect(await check([game])).toBe('CLEAR');
    expect(await check([{ ...game, participants: [{ ...person, id: 'other' }] }])).toBe('CONFLICT');
    expect(
      await check([
        ...Array.from({ length: 100 }, () => game),
        { ...game, organizer: { ...person, id: 'other' } },
      ]),
    ).toBe('CONFLICT');
    for (const delta of [
      { hasMore: true },
      { total: 2 },
      { offset: 1 },
      { identityFiltered: false },
    ]) {
      expect(await check([game], delta)).toBe('INCOMPLETE');
    }
    expect(await check([{ ...game, organizer: { phone: input.phoneE164 } }])).toBe('INCOMPLETE');
    expect(await check([null])).toBe('INCOMPLETE');
  });
  it('retains organizer and participant photos in the bounded Mongo projection', () => {
    expect(testing.legacyGameProjection).toMatchObject({
      'organizer.photo': 1,
      'organizer.status': 1,
      'participants.photo': 1,
    });
  });

  // Without the phone columns the in-memory VIEWER_PHONE lookup always sees `undefined`, so a
  // Mongo-sourced deployment can never prove a viewer's legacy player key.
  it('retains the phone columns the viewer-phone association proof matches in memory', () => {
    expect(testing.legacyGameProjection).toMatchObject({
      'organizer.phone': 1,
      'organizer.phoneNorm': 1,
      'participants.phone': 1,
      'participants.phoneNorm': 1,
    });
  });

  it('proves the viewer key from every stored phone shape and ignores another number', () => {
    for (const stored of [
      { phone: '79990000001' },
      { phone: '+7 (999) 000-00-01' },
      { phone: '89990000001' },
      { phone: '9990000001' },
      { phone: 79990000001 },
      { phoneNorm: '', phone: '+79990000001' },
    ]) {
      expect(
        testing.mapLegacyGame(phoneGameDocument(stored), '+79990000001')
          ?.viewerParticipantExternalId,
        JSON.stringify(stored),
      ).toBe('viewer-profile');
    }

    expect(
      testing.mapLegacyGame(phoneGameDocument({ phone: '+79990000002' }), '+79990000001')
        ?.viewerParticipantExternalId,
    ).toBeNull();
  });

  // The Mongo candidate filter selects these values; every one of them must resolve back to the same
  // viewer key, otherwise the filter fetches a row the matcher then drops.
  it('keeps the viewer-phone candidate filter aligned with the matcher', () => {
    const forms = testing.phoneCandidateForms(testing.normalizedPhoneKey('+7 (999) 000-00-01')!);
    expect(forms).toEqual([
      '79990000001',
      '+79990000001',
      '89990000001',
      '9990000001',
      79990000001,
    ]);
    for (const stored of forms) {
      expect(
        testing.mapLegacyGame(phoneGameDocument({ phone: stored }), '+79990000001')
          ?.viewerParticipantExternalId,
        String(stored),
      ).toBe('viewer-profile');
    }
  });

  it('builds a bounded targeted photo lookup and pseudonymizes its result', () => {
    const pipeline = testing.participantPhotoPipeline(['raw-player-1', 'raw-player-2']);
    expect(JSON.stringify(pipeline)).toContain(
      '"$or":[{"organizer.id":{"$in":["raw-player-1","raw-player-2"]}},' +
        '{"participants.id":{"$in":["raw-player-1","raw-player-2"]}}]',
    );
    expect(pipeline.at(-1)).toEqual({ $limit: 2 });
    expect(
      testing.normalizeMongoParticipantPhoto({
        id: 'raw-player-1',
        photo: 'https://562807.selcdn.ru/smstretching/player-one',
      }),
    ).toEqual({
      externalId: localVivaProfileAssociationId('raw-player-1'),
      externalAliases: ['raw-player-1'],
      avatarSourceUrl: 'https://562807.selcdn.ru/smstretching/player-one',
    });
    expect(
      testing.normalizeMongoParticipantPhoto({
        id: 'raw-player-2',
        photo: 'http://untrusted.invalid/player-two',
      }),
    ).toBeUndefined();
  });

  it('maps a selected Mongo document without leaking phones, payment URLs or provider booking IDs', () => {
    const mapped = testing.mapLegacyGame({
      id: 'legacy-game-1',
      status: 'PAID',
      updatedAt: '2026-07-18T07:00:00.000Z',
      organizer: {
        id: 'legacy-player-1',
        name: 'Анна',
        ratingNumeric: 3.8,
        phone: '+79990000001',
        photo: 'https://562807.selcdn.ru/smstretching/anna-photo',
      },
      participants: [
        { id: 'legacy-player-1', name: 'Анна', ratingNumeric: 3.8 },
        {
          id: 'legacy-player-2',
          name: 'Борис',
          rating: '4,2',
          phone: '+79990000002',
          photo: 'http://untrusted.invalid/boris-photo',
        },
      ],
      settings: {
        isPrivate: false,
        minRating: 3,
        maxRating: 4.6,
        payMode: 'split',
        ratingGame: true,
      },
      metadata: {
        gameFormat: 'doubles',
        gameTitle: 'Рейтинговая игра',
        vivaExerciseId: '11111111-1111-4111-8111-111111111111',
      },
      booking: {
        studioId: 'legacy-station-1',
        studioName: 'Терехово',
        roomId: 'legacy-court-1',
        roomName: 'Корт №4',
        timeFromIso: '2026-07-20T18:00:00+03:00',
        timeToIso: '2026-07-20T20:00:00+03:00',
        vivaExerciseId: '11111111-1111-4111-8111-111111111111',
      },
      payment: { paymentUrl: 'https://bank.invalid/secret' },
    });

    expect(mapped).toMatchObject({
      externalId: 'legacy-game-1',
      title: 'Рейтинговая игра',
      kind: 'RATING',
      visibility: 'PUBLIC',
      capacity: 4,
      paymentMode: 'SPLIT',
      levelFrom: 'C',
      levelTo: 'B',
      vivaExerciseExternalId: '11111111-1111-4111-8111-111111111111',
      participants: [
        {
          displayName: 'Анна',
          role: 'ORGANIZER',
          level: 'C+',
          levelValue: 3.8,
          avatarSourceUrl: 'https://562807.selcdn.ru/smstretching/anna-photo',
        },
        {
          displayName: 'Борис',
          role: 'PLAYER',
          level: 'B',
          levelValue: 4.2,
          avatarSourceUrl: null,
        },
      ],
    });
    expect(JSON.stringify(mapped)).not.toMatch(/phone|paymentUrl|bookingIds/i);
  });

  it('uses only explicitly PAID roster entries for the reminder-only private-game audience', () => {
    const raw = {
      ...phoneGameDocument({ status: 'PENDING' }),
      settings: { isPrivate: true, ratingGame: false },
      participants: [
        { id: 'pending-1', name: 'Pending 1', status: 'PENDING' },
        { id: 'pending-2', name: 'Pending 2', status: 'PENDING' },
        { id: 'cancelled', name: 'Cancelled', status: 'CANCELLED' },
        { id: 'unknown', name: 'Unknown' },
        { id: 'paid-after-old-capacity-cutoff', name: 'Paid', status: 'PAID' },
      ],
    };
    const generic = testing.mapLegacyGame(raw);
    const reminder = testing.mapLegacyGameReminder(raw);
    expect(generic?.participants.map((player) => player.externalId)).toEqual([
      'viewer-profile',
      'pending-1',
      'pending-2',
      'cancelled',
    ]);
    expect(reminder?.visibility).toBe('PRIVATE');
    expect(reminder?.participants.map((player) => player.externalId)).toEqual([
      'paid-after-old-capacity-cutoff',
    ]);
    expect(
      testing.mapLegacyGameReminder({
        ...raw,
        participants: Array.from({ length: 5 }, (_, index) => ({
          id: `paid-${index}`,
          name: `Paid ${index}`,
          status: 'PAID',
        })),
      }),
    ).toBeUndefined();
    expect(
      testing.mapLegacyGameReminder({
        ...raw,
        participants: [{ id: 'malformed-paid', status: 'PAID' }],
      }),
    ).toBeUndefined();
  });

  it('drops records without stable organizer, station or time identity', () => {
    expect(testing.mapLegacyGame({ id: 'legacy-game-2', status: 'PAID' })).toBeUndefined();
  });

  it('uses the public pseudonymous ID scheme and retains private source aliases for Mongo', () => {
    const exerciseId = '11111111-1111-4111-8111-111111111111';
    const mapped = testing.mapLegacyGame(
      {
        id: 'legacy-game-1',
        status: 'PAID',
        organizer: { id: 'legacy-player-1', name: 'Alexey Sergeev' },
        participants: [
          {
            id: 'legacy-player-1',
            name: 'Alexey Sergeev',
            phone: '+79990000001',
          },
        ],
        settings: { isPrivate: true, ratingGame: false },
        metadata: { gameFormat: 'doubles', vivaExerciseId: exerciseId },
        booking: {
          studioId: 'legacy-station-1',
          studioName: 'Терехово',
          timeFromIso: '2026-07-20T09:00:00+03:00',
          timeToIso: '2026-07-20T10:00:00+03:00',
          vivaExerciseId: exerciseId,
        },
      },
      '+79990000001',
    );

    expect(mapped).toBeDefined();
    const normalized = testing.normalizeMongoSnapshot(mapped!);
    expect(normalized).toMatchObject({
      vivaExerciseExternalId: localVivaExerciseAssociationId(exerciseId),
      viewerParticipantExternalId: localVivaProfileAssociationId('legacy-player-1'),
      externalAliases: ['legacy-game-1'],
      station: {
        externalAliases: ['legacy-station-1'],
      },
      participants: [
        {
          externalId: localVivaProfileAssociationId('legacy-player-1'),
          externalAliases: ['legacy-player-1'],
        },
      ],
    });
    expect(normalized.externalId).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sanitizes an over-broad public response while retaining player names', async () => {
    const fetchImplementation = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            games: [
              {
                id: 'secret-game-id',
                status: 'PAID',
                organizer: {
                  id: 'secret-player-id',
                  name: 'Настоящее имя',
                  phone: '+79990000001',
                  rating: 'D+',
                  photo: 'https://562807.selcdn.ru/smstretching/source-photo',
                },
                participants: [
                  {
                    id: 'secret-player-id',
                    name: 'Настоящее имя',
                    phone: '+79990000001',
                    rating: 'D+',
                  },
                ],
                settings: {
                  isPrivate: false,
                  minRating: 'D',
                  maxRating: 'C',
                  payMode: 'self',
                  ratingGame: true,
                },
                metadata: { gameFormat: 'doubles', gameTitle: 'Личный заголовок' },
                booking: {
                  studioId: 'secret-station-id',
                  studioName: 'Терехово',
                  roomId: 'secret-court-id',
                  roomName: 'Корт 1',
                  timeFromIso: '2026-07-20T18:00:00+03:00',
                  timeToIso: '2026-07-20T20:00:00+03:00',
                },
                payment: { paymentUrl: 'https://bank.invalid/private' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    const result = await new LegacyGamesPublicAdapter({
      fetchImplementation,
    }).readAvailable({ limit: 20 });

    expect(result[0]).toMatchObject({
      title: 'Личный заголовок',
      visibility: 'PUBLIC',
      levelFrom: 'D',
      levelTo: 'C',
      participants: [{ displayName: 'Настоящее имя', level: 'D+', levelValue: null }],
    });
    expect(result[0]?.participants[0]?.avatarSourceUrl).toBe(
      'https://562807.selcdn.ru/smstretching/source-photo',
    );
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('Настоящее имя');
    expect(serialized).not.toMatch(/secret-|79990000001|paymentUrl|bank\.invalid/);
  });

  it('reads a bounded real public Games window for a read-only staging mirror', async () => {
    const game = (id: string, startsAt: string) => ({
      id,
      status: 'PAID',
      organizer: { id: `${id}-organizer`, name: 'Настоящий игрок', rating: 'C' },
      participants: [{ id: `${id}-organizer`, name: 'Настоящий игрок', rating: 'C' }],
      settings: { isPrivate: false, ratingGame: false },
      metadata: { gameFormat: 'doubles' },
      booking: {
        studioId: 'station',
        studioName: 'Терехово',
        timeFromIso: startsAt,
        timeToIso: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
      },
    });
    const fetchImplementation = vi.fn(() =>
      Promise.resolve(
        Response.json({
          games: [
            game('before-window', '2026-07-23T09:00:00.000Z'),
            game('inside-window', '2026-07-25T09:00:00.000Z'),
            game('after-window', '2026-09-10T09:00:00.000Z'),
          ],
        }),
      ),
    );

    const result = await new LegacyGamesPublicAdapter({ fetchImplementation }).read({
      from: '2026-07-24T00:00:00.000Z',
      to: '2026-09-04T00:00:00.000Z',
      limit: 200,
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      title: 'Открытая игра 2×2',
      visibility: 'PUBLIC',
      participants: [{ displayName: 'Настоящий игрок' }],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('inside-window-organizer');
    expect(serialized).not.toContain('"externalId":"station"');
  });

  it('matches a requested Viva exercise in memory and returns only its sanitized local roster', async () => {
    const exerciseId = '11111111-1111-4111-8111-111111111111';
    const otherExerciseId = '22222222-2222-4222-8222-222222222222';
    const game = (
      id: string,
      vivaExerciseId: string,
      name: string,
      startsAt = '2026-07-21T09:00:00+03:00',
    ) => ({
      id,
      status: 'PAID',
      organizer: { id: `${id}-organizer`, name, rating: 'C', ratingNumeric: 3.44 },
      participants: [{ id: `${id}-organizer`, name, rating: 'C', ratingNumeric: 3.44 }],
      settings: { isPrivate: false, ratingGame: false },
      metadata: { gameFormat: 'doubles', vivaExerciseId },
      booking: {
        studioId: 'station',
        studioName: 'Терехово',
        timeFromIso: startsAt,
        timeToIso: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
        vivaExerciseId,
      },
    });
    const fetchImplementation = vi.fn((url: URL | RequestInfo) => {
      const requestedUrl = new URL(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      expect(requestedUrl.pathname).toBe('/lk/games');
      expect(requestedUrl.searchParams.get('public')).toBe('true');
      expect(requestedUrl.searchParams.get('available')).toBe('true');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            games: [
              game('requested-game', exerciseId, 'Настоящее имя'),
              game(
                'same-exercise-other-date',
                exerciseId,
                'Игрок другого дня',
                '2026-07-22T09:00:00+03:00',
              ),
              game('other-game', otherExerciseId, 'Другое имя'),
            ],
          }),
          { status: 200 },
        ),
      );
    });

    const result = await new LegacyGamesPublicAdapter({
      fetchImplementation,
    }).readByVivaExerciseIds({
      exerciseExternalIds: [exerciseId],
      exerciseOccurrences: [
        { exerciseExternalId: exerciseId, startsAt: '2026-07-21T06:00:00.000Z' },
      ],
      limit: 5,
    });

    expect(result).toHaveLength(1);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(result[0]).toMatchObject({
      vivaExerciseExternalId: localVivaExerciseAssociationId(exerciseId),
      participants: [
        {
          externalId: localVivaProfileAssociationId('requested-game-organizer'),
          displayName: 'Настоящее имя',
          levelValue: 3.44,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /requested-game|same-exercise-other-date|Игрок другого дня|other-game|Другое имя/,
    );
  });

  it('single-flights one bounded public page for one thousand targeted Home bridge reads', async () => {
    const exerciseId = '11111111-1111-4111-8111-111111111111';
    const fetchImplementation = vi.fn(() =>
      Promise.resolve(
        Response.json({
          games: [
            {
              id: 'requested-game',
              status: 'PAID',
              organizer: {
                id: 'requested-game-organizer',
                name: 'Настоящее имя',
                rating: 'C',
              },
              participants: [
                {
                  id: 'requested-game-organizer',
                  name: 'Настоящее имя',
                  rating: 'C',
                },
              ],
              settings: { isPrivate: false, ratingGame: true },
              metadata: { gameFormat: 'doubles', vivaExerciseId: exerciseId },
              booking: {
                studioId: 'station',
                studioName: 'Терехово',
                timeFromIso: '2026-07-21T09:00:00+03:00',
                timeToIso: '2026-07-21T10:00:00+03:00',
                vivaExerciseId: exerciseId,
              },
            },
          ],
        }),
      ),
    );
    const adapter = new LegacyGamesPublicAdapter({
      fetchImplementation,
      freshTtlMs: 60_000,
    });

    const results = await Promise.all(
      Array.from({ length: 1_000 }, () =>
        adapter.readByVivaExerciseIds({
          exerciseExternalIds: [exerciseId],
          exerciseOccurrences: [
            { exerciseExternalId: exerciseId, startsAt: '2026-07-21T06:00:00.000Z' },
          ],
          limit: 1,
        }),
      ),
    );

    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(1_000);
    expect(results.every((items) => items.length === 1)).toBe(true);
    expect(JSON.stringify(results[0])).not.toMatch(/requested-game|requested-game-organizer/);
  });

  it('reads the authenticated viewer CUP history and filters it by Viva-proven exercises', async () => {
    const exerciseId = '11111111-1111-4111-8111-111111111111';
    const fetchImplementation = vi.fn((url: URL | RequestInfo) => {
      const requestedUrl = new URL(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      expect(requestedUrl.pathname).toBe('/lk/games/by-phone');
      expect(requestedUrl.searchParams.get('phone')).toBe('79990000001');
      expect(requestedUrl.searchParams.get('includePast')).toBe('true');
      expect(requestedUrl.searchParams.get('limit')).toBe('500');
      return Promise.resolve(
        Response.json({
          games: [
            {
              id: 'historical-game',
              status: 'PAID',
              organizer: {
                id: 'viewer-profile',
                name: 'Alexey',
                phone: '+7 (999) 000-00-01',
              },
              participants: [
                {
                  id: 'viewer-profile',
                  name: 'Alexey',
                  phone: '+7 (999) 000-00-01',
                  status: 'PAID',
                },
              ],
              settings: { isPrivate: true, ratingGame: false },
              metadata: { gameFormat: 'doubles', vivaExerciseId: exerciseId },
              booking: {
                studioId: 'station',
                studioName: 'Терехово',
                timeFromIso: '2026-07-20T09:00:00+03:00',
                timeToIso: '2026-07-20T10:00:00+03:00',
                vivaExerciseId: exerciseId,
              },
            },
          ],
        }),
      );
    });

    const result = await new LegacyGamesPublicAdapter({
      fetchImplementation,
    }).readByVivaExerciseIds({
      exerciseExternalIds: [exerciseId],
      limit: 1,
      viewerPhoneE164: '+7 (999) 000-00-01',
    });

    expect(result).toHaveLength(1);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(result[0]?.viewerParticipantExternalId).toBe(
      localVivaProfileAssociationId('viewer-profile'),
    );
    expect(JSON.stringify(result)).not.toContain('79990000001');
  });

  it('proves the viewer player key from the provider phone alone and keeps the phone out', async () => {
    const fetchImplementation = vi.fn((url: URL | RequestInfo) => {
      const requestedUrl = new URL(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      expect(requestedUrl.pathname).toBe('/lk/games/by-phone');
      expect(requestedUrl.searchParams.get('phone')).toBe('79990000001');
      return Promise.resolve(
        Response.json({
          games: [
            {
              id: 'viewer-game',
              status: 'PAID',
              organizer: { id: 'organizer-player', name: 'Борис' },
              participants: [
                { id: 'viewer-profile', name: 'Анна', phone: '+79990000001', status: 'PAID' },
              ],
              settings: { isPrivate: true, ratingGame: false },
              metadata: { gameFormat: 'doubles' },
              booking: {
                studioId: 'station',
                studioName: 'Терехово',
                timeFromIso: '2026-07-20T09:00:00+03:00',
                timeToIso: '2026-07-20T10:00:00+03:00',
              },
            },
            {
              id: 'other-game',
              status: 'PAID',
              organizer: { id: 'organizer-player', name: 'Борис' },
              participants: [{ id: 'other-player', name: 'Пётр', status: 'PAID' }],
              settings: { isPrivate: true, ratingGame: false },
              metadata: { gameFormat: 'doubles' },
              booking: {
                studioId: 'station',
                studioName: 'Терехово',
                timeFromIso: '2026-07-21T09:00:00+03:00',
                timeToIso: '2026-07-21T10:00:00+03:00',
              },
            },
          ],
        }),
      );
    });

    const result = await new LegacyGamesPublicAdapter({
      fetchImplementation,
    }).readByViewerPhone({ phoneE164: '+7 (999) 000-00-01', limit: 5 });

    expect(fetchImplementation).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.viewerParticipantExternalId).toBe(
      localVivaProfileAssociationId('viewer-profile'),
    );
    expect(JSON.stringify(result)).not.toContain('79990000001');
    expect(JSON.stringify(result)).not.toContain('viewer-profile');
  });

  it('refuses a viewer-phone read without a usable phone and bounds the limit', async () => {
    const fetchImplementation = vi.fn();
    const adapter = new LegacyGamesPublicAdapter({ fetchImplementation });

    await expect(adapter.readByViewerPhone({ phoneE164: '', limit: 5 })).resolves.toEqual([]);
    await expect(adapter.readByViewerPhone({ phoneE164: '123', limit: 5 })).resolves.toEqual([]);
    await expect(
      adapter.readByViewerPhone({ phoneE164: '+79990000001', limit: 0 }),
    ).rejects.toThrow('LEGACY_GAMES_LIMIT_INVALID');
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it('continues through CUP history pages until it finds an older Viva exercise', async () => {
    const exerciseId = '21111111-1111-4111-8111-111111111111';
    const fetchImplementation = vi.fn((url: URL | RequestInfo) => {
      const requestedUrl = new URL(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      const offset = requestedUrl.searchParams.get('offset');
      if (offset === '0') {
        return Promise.resolve(Response.json({ games: [], total: 501, hasMore: true }));
      }
      expect(offset).toBe('500');
      return Promise.resolve(
        Response.json({
          games: [
            {
              id: 'older-historical-game',
              status: 'PAID',
              organizer: { id: 'viewer-profile', name: 'Alexey' },
              participants: [{ id: 'viewer-profile', name: 'Alexey', status: 'PAID' }],
              settings: { isPrivate: true, ratingGame: false },
              metadata: { gameFormat: 'doubles', vivaExerciseId: exerciseId },
              booking: {
                studioId: 'station',
                studioName: 'Терехово',
                timeFromIso: '2025-07-20T09:00:00+03:00',
                timeToIso: '2025-07-20T10:00:00+03:00',
                vivaExerciseId: exerciseId,
              },
            },
          ],
          total: 501,
          hasMore: false,
        }),
      );
    });

    const result = await new LegacyGamesPublicAdapter({
      fetchImplementation,
    }).readByVivaExerciseIds({
      exerciseExternalIds: [exerciseId],
      limit: 1,
      viewerPhoneE164: '+7 (999) 000-00-01',
    });

    expect(result).toHaveLength(1);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('single-flights tournament schedules and strips participant identities from summaries', async () => {
    const fetchImplementation = vi.fn().mockResolvedValue(
      Response.json([
        {
          id: 'legacy-tournament-id',
          name: 'Воскресный Мексикано',
          rawStatus: 'REGISTRATION',
          isPublic: true,
          startsAt: '2026-07-26T19:00:00+03:00',
          endsAt: '2026-07-26T21:00:00+03:00',
          studioId: 'legacy-station-42',
          locationName: 'Селигерская · Корт №1',
          trainerName: 'Кирилл Твердохлеб',
          trainerId: 'viva-trainer-42',
          trainerAvatarUrl: 'https://external.example/private-trainer-photo-id',
          accessLevels: ['2.25', '3.375'],
          tournamentType: 'Мексикано',
          maxPlayers: 16,
          participantsCount: 12,
          waitlistCount: 2,
          participants: [{ id: 'private-player-id', name: 'Игрок', phone: '79990000001' }],
        },
      ]),
    );
    const adapter = new LegacyTournamentSummaryAdapter({ fetchImplementation });

    const results = await Promise.all(
      Array.from({ length: 1_000 }, () => adapter.readDate('2026-07-26')),
    );
    const first = results[0];

    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result === first)).toBe(true);
    expect(first).toEqual([
      expect.objectContaining({
        title: 'Воскресный Мексикано',
        venue: 'Селигерская',
        levelRange: { from: 'D+', to: 'C' },
        organizer: { displayName: 'Кирилл Твердохлеб', avatarUrl: null },
        capacity: { total: 16, registered: 12, open: 4, waitlist: 2 },
      }),
    ]);
    expect(JSON.stringify(first)).not.toMatch(
      /79990000001|private-player-id|private-trainer-photo-id|participants/,
    );
    expect(adapter.readAvatarSource(first?.[0]?.id ?? '')).toBe(
      'https://external.example/private-trainer-photo-id',
    );
    expect(adapter.readStationExternalId(first?.[0]?.id ?? '')).toBe(
      '92504a5e8432fb6de6da92476c846e75c571a0d47a6c4cd9662cab48d38fe4d0',
    );
    expect(adapter.readExerciseExternalId(first?.[0]?.id ?? '')).toBe('legacy-tournament-id');
    expect(adapter.readTrainerAvatarSource(first?.[0]?.id ?? '')).toEqual({
      provider: 'VIVA',
      providerTrainerId: 'viva-trainer-42',
      displayName: 'Кирилл Твердохлеб',
      sourceUrl: 'https://external.example/private-trainer-photo-id',
    });
  });

  it('fails a tournament date closed instead of truncating an oversized source page', async () => {
    const adapter = new LegacyTournamentSummaryAdapter({
      fetchImplementation: vi.fn().mockResolvedValue(Response.json(Array.from({ length: 501 }))),
    });

    await expect(adapter.readDate('2026-07-26')).rejects.toThrow(
      'TOURNAMENT_SUMMARY_RESPONSE_TOO_LARGE',
    );
  });

  it('reads one safe tournament roster and removes cancelled and duplicate bookings', async () => {
    const fetchImplementation = vi.fn((input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.pathname === '/api/tournaments') {
        return Promise.resolve(
          Response.json([
            {
              id: '4647f06f-c846-45f3-b89b-662d0b58671b',
              name: 'Мексикано',
              rawStatus: 'REGISTRATION',
              isPublic: true,
              startsAt: '2026-08-01T14:00:00+03:00',
              endsAt: '2026-08-01T16:00:00+03:00',
              maxPlayers: 12,
              participantsCount: 2,
            },
          ]),
        );
      }
      return Promise.resolve(
        Response.json([
          {
            id: 'booking-1',
            client: {
              id: 'viva-client-1',
              firstName: 'Анна',
              lastName: 'Иванова',
              phone: '79990000001',
            },
            rating: '2.5',
          },
          {
            id: 'booking-2',
            client: { id: 'viva-client-1', firstName: 'Анна', lastName: 'Иванова' },
            rating: '2.5',
          },
          {
            id: 'booking-3',
            isCancelled: true,
            client: { id: 'viva-client-2', firstName: 'Пётр' },
          },
        ]),
      );
    });
    const adapter = new LegacyTournamentSummaryAdapter({ fetchImplementation });
    const [summary] = await adapter.readDate('2026-08-01');
    const roster = await adapter.readParticipants(summary?.id ?? '');

    expect(roster.items).toEqual([
      expect.objectContaining({ displayName: 'Анна Иванова', level: 'D+' }),
    ]);
    expect(roster.items[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(roster)).not.toMatch(/viva-client|booking-|79990000001/);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('reads only explicitly completed tournament standings through the private mapping boundary', async () => {
    const exerciseExternalId = '4647f06f-c846-45f3-b89b-662d0b58671b';
    const fetchImplementation = vi.fn((input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      expect(url.pathname).toBe('/lk/tournaments/americano/history');
      expect(url.searchParams.get('tournamentId')).toBe(exerciseExternalId);
      return Promise.resolve(
        Response.json([
          {
            tournamentId: exerciseExternalId,
            updatedAt: '2026-07-29T20:00:00.000Z',
            params: { status: 'completed' },
            summary: {
              status: 'completed',
              finished: true,
              completedAt: '2026-07-29T20:00:00.000Z',
            },
            standings: [
              { id: 'viva-player-3', name: 'Максим Орлов', rank: 3 },
              { id: 'viva-player-1', name: 'Иван Петров', rank: 1 },
              { id: 'viva-player-4', name: 'Alexey Sergeev', rank: 5 },
              { id: 'viva-player-2', name: 'Артём Сидоров', rank: 2 },
            ],
          },
        ]),
      );
    });
    const adapter = new LegacyTournamentResultAdapter({ fetchImplementation });

    const result = await adapter.read(exerciseExternalId);

    expect(result).toMatchObject({
      status: 'CONFIRMED',
      podium: [
        { externalParticipantId: 'viva-player-1', displayName: 'Иван Петров', place: 1 },
        { externalParticipantId: 'viva-player-2', displayName: 'Артём Сидоров', place: 2 },
        { externalParticipantId: 'viva-player-3', displayName: 'Максим Орлов', place: 3 },
      ],
      standings: [
        { place: 1 },
        { place: 2 },
        { place: 3 },
        { externalParticipantId: 'viva-player-4', place: 5 },
      ],
      sourceUpdatedAt: '2026-07-29T20:00:00.000Z',
    });
    expect(result?.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not confirm standings without an explicit completed summary', async () => {
    const adapter = new LegacyTournamentResultAdapter({
      fetchImplementation: vi.fn().mockResolvedValue(
        Response.json([
          {
            tournamentId: 'legacy-tournament',
            params: { status: 'in_progress' },
            summary: { status: 'in_progress', finished: false },
            standings: [
              { id: 'one', name: 'Один', rank: 1 },
              { id: 'two', name: 'Два', rank: 2 },
              { id: 'three', name: 'Три', rank: 3 },
            ],
          },
        ]),
      ),
    });

    await expect(adapter.read('legacy-tournament')).resolves.toBeNull();
  });

  it('retries a temporary tournament-result failure and caches the confirmed response', async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json([
          {
            tournamentId: 'legacy-tournament',
            params: { status: 'completed' },
            summary: { status: 'completed', finished: true },
            standings: [
              { id: 'one', name: 'Один', rank: 1 },
              { id: 'two', name: 'Два', rank: 2 },
              { id: 'three', name: 'Три', rank: 3 },
            ],
          },
        ]),
      );
    const adapter = new LegacyTournamentResultAdapter({ fetchImplementation });

    await expect(adapter.read('legacy-tournament')).resolves.toMatchObject({
      status: 'CONFIRMED',
    });
    await expect(adapter.read('legacy-tournament')).resolves.toMatchObject({
      status: 'CONFIRMED',
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it('bounds chunked tournament-result responses before buffering them', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('x'.repeat(128)));
            controller.close();
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    const adapter = new LegacyTournamentResultAdapter({
      fetchImplementation,
      maxResponseBytes: 32,
      maxAttempts: 1,
    });

    await expect(adapter.read('legacy-tournament')).rejects.toThrow(
      'TOURNAMENT_RESULT_RESPONSE_TOO_LARGE',
    );
  });

  it('evicts the oldest tournament-result cache entries at the configured bound', async () => {
    const fetchImplementation = vi.fn<typeof fetch>((input) => {
      const requestUrl =
        input instanceof Request ? input.url : typeof input === 'string' ? input : input.href;
      const tournamentId = new URL(requestUrl).searchParams.get('tournamentId');
      return Promise.resolve(
        Response.json([
          {
            tournamentId,
            params: { status: 'completed' },
            summary: { status: 'completed', finished: true },
            standings: [
              { id: 'one', name: 'Один', rank: 1 },
              { id: 'two', name: 'Два', rank: 2 },
              { id: 'three', name: 'Три', rank: 3 },
            ],
          },
        ]),
      );
    });
    const adapter = new LegacyTournamentResultAdapter({
      fetchImplementation,
      maxCacheEntries: 2,
    });

    await adapter.read('tournament-1');
    await adapter.read('tournament-2');
    await adapter.read('tournament-3');
    await adapter.read('tournament-1');

    expect(fetchImplementation).toHaveBeenCalledTimes(4);
  });
});

it('drops stale tournament station bindings and verifies the actual studio name', async () => {
  const base = {
    id: 'fixture',
    name: 'Test',
    locationName: 'Station',
    maxPlayers: 8,
    participantsCount: 2,
    rawStatus: 'REGISTRATION',
    startsAt: '2035-04-02T10:00:00Z',
    endsAt: '2035-04-02T12:00:00Z',
  };
  const fetchImplementation = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ ...base, studioId: 'studio', studioName: 'Station' }]))
    .mockResolvedValueOnce(Response.json([{ ...base, studioId: 'studio' }]))
    .mockResolvedValueOnce(Response.json([base]));
  let now = Date.now();
  const adapter = new LegacyTournamentSummaryAdapter({
    fetchImplementation,
    now: () => now,
    freshTtlMs: 1000,
  });
  const [first] = await adapter.readDate('2035-04-02');
  expect(adapter.readStationExternalId(first!.id, 'Station')).toBeTruthy();
  now += 2000;
  await adapter.readDate('2035-04-02');
  expect(adapter.readStationExternalId(first!.id, 'Station')).toBeUndefined();
  expect(adapter.readStationExternalId(first!.id)).toBeTruthy();
  now += 2000;
  await adapter.readDate('2035-04-02');
  expect(adapter.readStationExternalId(first!.id)).toBeUndefined();
});

describe('LK1 quarter admission import', () => {
  it('keeps the original source version and reads the schedule bounds in both payment modes', () => {
    expect(testing.legacyGameProjection).toHaveProperty(['metadata.ratingRangePrecise'], 1);
    for (const payMode of ['self', 'split']) {
      const row = {
        ...phoneGameDocument({}),
        settings: { payMode, minRating: 'D+', maxRating: 'D+', ratingGame: true },
      };
      const before = testing.mapLegacyGame(row);
      expect(before).toBeDefined();
      const map = (minLevel: number, maxLevel: number) =>
        testing.mapLegacyGame({
          ...row,
          metadata: {
            ...row.metadata,
            ratingRangePrecise: { minGrade: 'D+', maxGrade: 'D+', minLevel, maxLevel },
          },
        });
      expect(map(2, 3)).toMatchObject({
        levelFrom: 'D+',
        levelTo: 'D+',
        externalVersion: before?.externalVersion,
        lk1RatingRange: { from: 225000, until: 275000 },
      });
      expect(map(4, 1)).toBeUndefined();
      expect(map(1, 5)).toBeUndefined();
    }
  });
  it('respects disabled queues and rejects conflicting quarter game capacities', () => {
    const raw = phoneGameDocument({});
    const game = {
      ...raw,
      settings: { payMode: 'split', minRating: 'D+', maxRating: 'D+', ratingGame: true },
      metadata: {
        ...raw.metadata,
        gameFormat: 'doubles',
        ratingRangePrecise: { minGrade: 'D+', maxGrade: 'D+', minLevel: 2, maxLevel: 3 },
      },
    };
    expect(
      testing.mapLegacyGame({ ...game, invite: { maxPlayers: 4, waitlistEnabled: false } }),
    ).toMatchObject({ capacity: 4, waitlistEnabled: false });
    expect(testing.mapLegacyGame({ ...game, invite: { maxPlayers: 2 } })).toBeUndefined();
    expect(
      testing.mapLegacyGame({ ...game, metadata: { ...game.metadata, playersLimit: 2 } }),
    ).toBeUndefined();
    expect(
      testing.mapLegacyGame({
        ...game,
        metadata: { ...game.metadata, gameFormat: 'singles' },
        participants: ['first', 'second', 'third'].map((id) => ({
          id,
          name: id,
          status: 'CONFIRMED',
        })),
      }),
    ).toBeUndefined();
    expect(
      testing.mapLegacyGame({ ...game, metadata: { ...game.metadata, waitlistEnabled: false } }),
    ).toMatchObject({ waitlistEnabled: false });
  });

  it('includes 7.00000 and preserves old zero-based selections', () => {
    const raw = { ...phoneGameDocument({}), settings: { minRating: 'A', maxRating: 'A' } };
    const map = (n: number) =>
      testing.mapLegacyGame({
        ...raw,
        metadata: {
          ratingRangePrecise: {
            minGrade: 'A',
            maxGrade: 'A',
            minLevel: n,
            maxLevel: 4,
          },
        },
      });
    expect(map(4)?.lk1RatingRange).toEqual({ from: 662500, until: 700001 });
    expect(map(0)).toBeDefined();
    expect(map(0)?.lk1RatingRange).toBeUndefined();
  });
});

it('accepts only a final, published FPR league protocol behind the generic waiting status', async () => {
  const exercise = 'physical';
  const publication = { communityId: 'club', publicationId: 'post' };
  const finishedAt = '2027-01-01T12:00:00Z';
  const state = {
    version: 'fpr-6x25-1.1.0',
    testMode: false,
    status: 'completed',
    tournamentId: exercise,
    finishedAt,
    attempts: Array.from({ length: 6 }, (_, i) => ({ round: i + 1, status: 'closed' })),
    communityRating: {
      policy: 'community-tournament-v1',
      sourceExerciseId: exercise,
      ...publication,
    },
  };
  const waiting = 'awaiting_league_rules';
  const protocol = {
    tournamentId: exercise,
    tournamentType: 'fpr_6x25',
    updatedAt: finishedAt,
    publishedCommunities: [publication],
    params: {
      status: waiting,
      leagueResultStatus: 'pending_community_recalculation',
      sourceExerciseId: exercise,
      fpr6x25: state,
    },
    summary: { status: waiting, finished: false },
    standings: [90, 80, 70, 60].map((pointsFor, i) => ({
      name: 'Test ' + i,
      id: 'p' + i,
      pointsFor,
      pointsAgainst: 150 - pointsFor,
      matchesPlayed: 6,
      status: 'active',
      rank: i + 1,
    })),
  };
  const read = (raw: unknown) =>
    new LegacyTournamentResultAdapter({
      fetchImplementation: () => Promise.resolve(Response.json([raw])),
    }).read(exercise);
  const result = await read(protocol);
  expect(result?.id).toBe('853cca61-4df4-4d99-9d22-3906a886ec41');
  expect(result?.standings[1]).toMatchObject({ place: 2, pointsDiff: 10 });
  expect(result?.publicationIds).toEqual(['club']);
  const withdrawn = { ...protocol.standings[0], id: 'out', status: 'DNF', rank: null };
  expect(
    (await read({ ...protocol, standings: [...protocol.standings, withdrawn] }))?.standings,
  ).toHaveLength(4);
  expect(
    await read({ ...protocol, standings: [...protocol.standings, { ...withdrawn, rank: 5 }] }),
  ).toBeNull();
  for (const change of [
    { testMode: true },
    { status: 'in_progress' },
    { tournamentId: 'foreign' },
    { finishedAt: null },
    { attempts: state.attempts.slice(1) },
    { communityRating: { ...state.communityRating, publicationId: 'other' } },
  ])
    expect(
      await read({ ...protocol, params: { ...protocol.params, fpr6x25: { ...state, ...change } } }),
    ).toBeNull();
  for (const change of [
    { publishedCommunities: [] },
    { archived: true },
    { state: 'cancelled' },
    { tournamentType: 'americano' },
  ])
    expect(await read({ ...protocol, ...change })).toBeNull();
});
