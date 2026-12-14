import { describe, it, expect, vi } from 'vitest';
import { createNodeRedDiscoverySource } from './node-red-discovery.js';

const now = new Date('2030-01-01T10:00:00Z');
const exerciseId = '00000000-0000-4000-8000-000000000001';
const studioId = '00000000-0000-4000-8000-000000000002';
const stationId = '00000000-0000-4000-8000-000000000003';
const stations = { [studioId]: { stationId, timeZone: 'Europe/Moscow' } };
const approved = {
  id: 'approved-game',
  exerciseId,
  studioId,
  studioName: 'Club',
  roomName: 'Court 2',
  startsAt: '2030-01-01T11:00:00Z',
  endsAt: '2030-01-01T12:00:00Z',
  participants: 1,
  waitlist: 0,
  ratingGame: false,
  capacity: 4,
  joinPrice: '2000',
};
const booking = {
  studioId,
  studioName: approved.studioName,
  roomName: approved.roomName,
  timeFromIso: approved.startsAt,
  timeToIso: approved.endsAt,
  startTs: Date.parse(approved.startsAt),
  endTs: Date.parse(approved.endsAt),
  exerciseId,
  vivaExerciseId: exerciseId,
};
const metadata = {
  exerciseId,
  vivaExerciseId: exerciseId,
  joinPrice: approved.joinPrice,
  gameTitle: 'hidden-title',
};
const game = {
  id: approved.id,
  tenantKey: null,
  status: 'PAID',
  archived: false,
  settings: { isPrivate: false, ratingGame: false },
  payment: { paid: true },
  booking,
  metadata,
  participants: [{ id: 'hidden-player', name: 'hidden-name' }],
  waitlist: [],
};
const page = {
  public: true,
  identityFiltered: false,
  clientId: null,
  date: null,
  paymentRef: null,
  bookingIds: [],
  offset: 0,
  limit: 501,
  hasMore: false,
  total: 1,
  games: [game],
};
function read(data: unknown, at = now) {
  return createNodeRedDiscoverySource([approved], stations, () =>
    Promise.resolve(Response.json(data)),
  ).read(at);
}

describe('approved public Node-RED games', () => {
  it('uses only anonymous fixed HTTPS GET and projects anonymous cards with internal suppression keys', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page));
    const source = createNodeRedDiscoverySource([approved], stations, request);
    const items = await source.read(now);
    expect(request).toHaveBeenCalledWith(
      'https://padlhub.su/lk/games?public=true&available=true&limit=501&offset=0',
      {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: { accept: 'application/json' },
        signal: expect.any(AbortSignal) as AbortSignal,
      },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.gameKeys).toContain(approved.id);
    expect(items[0]?.exerciseKeys).toContain(exerciseId);
    expect(items[0]?.card).toMatchObject({
      stationId,
      participants: [],
      result: null,
      price: null,
      freePlaces: null,
      status: 'SCHEDULED',
      station: 'Club',
      court: 'Court 2',
    });
    expect(JSON.stringify(items[0]?.card)).not.toMatch(/hidden|approved-game|00000000000[12]/);
    await source.close();
  });
  it.each([
    { id: 'unknown' },
    { settings: { isPrivate: false, ratingGame: true } },
    { invite: { maxPlayers: 2 } },
    { id: 'Approved-game' },
    { tenantKey: 'local-padel' },
    { tenantKey: 'other' },
    { tenantKey: undefined },
    { archived: true },
    { archived: undefined },
    { settings: { isPrivate: true } },
    { settings: {} },
    { payment: { paid: false } },
    { payment: {} },
    { status: 'CANCELLED' },
    { status: 'DRAFT' },
    { booking: { ...booking, studioId: exerciseId } },
    { booking: { ...booking, roomName: 'Court 3' } },
    { booking: { ...booking, startTs: booking.startTs + 1 } },
    { booking: { ...booking, timeFromIso: booking.timeToIso } },
    { metadata: { ...metadata, exerciseId: studioId } },
    { metadata: { ...metadata, joinPrice: '1000' } },
    { participants: [] },
    { waitlist: [{}] },
  ])('withdraws an unapproved or altered row %#', async (delta) => {
    expect(await read({ ...page, games: [{ ...game, ...delta }] })).toEqual([]);
  });
  it('withdraws at start and on removal', async () => {
    expect(await read(page, new Date(approved.startsAt))).toEqual([]);
    expect(await read({ ...page, games: [], total: 0 })).toEqual([]);
  });
  it.each([
    { public: false },
    { bookingIds: ['hidden'] },
    { clientId: 'hidden' },
    { paymentRef: 'hidden' },
    { date: '2030-01-01' },
    { identityFiltered: true },
    { hasMore: true },
    { limit: 10 },
    { offset: 1 },
    { total: 2 },
    { games: [null] },
    { games: [game, game], total: 2 },
    { games: [game, { ...game, id: 'other' }], total: 2 },
  ])('rejects partial, ambiguous and malformed pages %#', async (delta) => {
    await expect(read({ ...page, ...delta })).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
  });
  it('bounds total rows and decompressed bytes', async () => {
    await expect(
      read({ ...page, games: Array.from({ length: 501 }, () => game), total: 501 }),
    ).rejects.toMatchObject({ code: 'SOURCE_LIMIT' });
    await expect(read('x'.repeat(12 * 1024 * 1024))).rejects.toMatchObject({
      code: 'SOURCE_LIMIT',
    });
  });
  it('redacts network errors, opens the circuit and recovers after cooldown', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('private data'));
    const source = createNodeRedDiscoverySource([approved], stations, request);
    for (let i = 0; i < 4; i++)
      await expect(source.read(now)).rejects.toThrow(/^SOURCE_UNAVAILABLE$/);
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(Response.json(page));
    expect(await source.read(new Date(now.getTime() + 120000))).toHaveLength(1);
  });
});

describe('mapped public station admission', () => {
  const player = {
    id: 'synthetic',
    name: 'Иван Скрытый',
    ratingNumeric: '3.65',
    status: 'CONFIRMED',
  };
  const split = {
    enabled: true,
    status: 'ACTIVE',
    vivaExerciseId: exerciseId,
    shareCount: 4,
    totalAmount: 8000,
    payments: [
      { id: 'payment-id', clientId: player.id, status: 'PAID' },
      { clientId: 'hold', status: 'PAYMENT_PENDING', createdAt: '2030-01-01T09:55:00Z' },
    ],
  };
  const mapped = {
    ...game,
    source: 'padlhub_lk',
    createdByFlow: true,
    organizer: { id: player.id },
    participants: [player],
    invite: { maxPlayers: 4, waitlistEnabled: true },
    settings: { ...game.settings, minRating: 'D+', maxRating: 'C', payMode: 'split' },
    metadata: { ...metadata, splitPayment: split, matchResult: { status: 'NO_RESULT' } },
    payment: { paid: true, paidAt: '2030-01-01T09:00:00Z' },
    booking: { ...booking, bookingIds: [exerciseId] },
  };
  const admission = {
    mode: 'MAPPED_PUBLIC',
    studios: [{ studioId, studioName: 'Club', slug: 'club' }],
  } as const;
  const observe = (rows: unknown[], at = now) =>
    createNodeRedDiscoverySource(admission, stations, () =>
      Promise.resolve(Response.json({ ...page, games: rows, total: rows.length })),
    ).read(at);
  it('admits new IDs, recomputes changed public fields and removes absent rows', async () => {
    const [item] = await observe([mapped]);
    expect(item?.expectedStationSlug).toBe('club');
    expect(item?.card).toMatchObject({
      participants: ['Иван (C+)'],
      freePlaces: 2,
      estimatedJoinRub: 2000,
      price: null,
      levelRange: 'D+–C',
      court: 'Court 2',
      stationId,
    });
    expect(JSON.stringify(item?.card)).not.toMatch(
      /Скрытый|synthetic|payment-id|hidden|hold|approved-game|00000000000[12]/u,
    );
    const changed = {
      ...mapped,
      booking: { ...mapped.booking, roomName: 'Court 4' },
      participants: [player, { id: 'two', name: '8 (123) 456-78-90', status: 'CONFIRMED' }],
    };
    const [updated] = await observe([changed], new Date('2030-01-01T10:06:00Z'));
    expect(updated?.card).toMatchObject({
      id: item?.card.id,
      court: 'Court 4',
      freePlaces: 2,
      participants: ['Иван (C+)', 'Игрок'],
    });
    expect(await observe([{ ...mapped, id: 'another' }])).toHaveLength(1);
    expect(await observe([], now)).toEqual([]);
    expect(await observe([mapped], new Date(approved.startsAt))).toEqual([]);
  });
  it.each([
    { tenantKey: 'other' },
    { tenantKey: undefined },
    { archived: true },
    { createdByFlow: false },
    { source: 'other' },
    { status: 'CANCELED' },
    { status: 'FINISHED' },
    { status: 'DRAFT' },
    { status: 'PAYMENT_PENDING' },
    { settings: { ...mapped.settings, isPrivate: true } },
    { settings: { ...mapped.settings, isPrivate: undefined } },
    { payment: { paid: true } },
    { payment: { ...mapped.payment, paid: false } },
    { payment: { ...mapped.payment, paidAt: approved.endsAt } },
    { booking: { ...mapped.booking, studioId: exerciseId } },
    { booking: { ...mapped.booking, studioName: 'Another' } },
    { booking: { ...mapped.booking, roomName: '8 (900) 000-00-00' } },
    { booking: { ...mapped.booking, bookingIds: [] } },
    { booking: { ...mapped.booking, exerciseId: stationId } },
    { booking: { ...mapped.booking, endTs: booking.startTs } },
    { metadata: { ...mapped.metadata, matchResult: { status: 'CONFIRMED' } } },
    {
      metadata: {
        ...mapped.metadata,
        matchResult: { status: 'NO_RESULT', confirmedAt: approved.startsAt },
      },
    },
    { metadata: { ...mapped.metadata, bookingMissing: true } },
    {
      metadata: { ...mapped.metadata, splitPayment: { ...split, cancelledAt: approved.startsAt } },
    },
    {
      metadata: {
        ...mapped.metadata,
        splitPayment: { ...split, vivaCancellation: { exerciseCancelled: true } },
      },
    },
    { metadata: { ...mapped.metadata, splitPayment: { ...split, status: 'CANCELED' } } },
    { participants: [] },
    { participants: [player, player] },
  ])('excludes closed, ambiguous or unconfirmed rows %#', async (delta) => {
    expect(await observe([{ ...mapped, ...delta }])).toEqual([]);
  });
  it('does not present a settlement or a conflicting price as the join cost', async () => {
    const [item] = await observe([
      { ...mapped, metadata: { ...mapped.metadata, joinPrice: '500' } },
    ]);
    expect(item?.card.price).toBeNull();
    expect(item?.card.estimatedJoinRub).toBeUndefined();
  });
});
