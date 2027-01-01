// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookingPreferences, BookingRecommendationPage } from './auth-gateway.js';
import { clearHomeEvents, openHomeEvents } from './home-event-cache.js';

const key = 'phub.home.events.v1';
const owner = ['example.test', 'padlhub', 'tenant-A', 'player-A'];
const open = (scope = owner, limit = 6) => openHomeEvents(scope, limit, () => true);
const preferences: BookingPreferences = {
  favoriteStationIds: [],
  preferredTimeWindows: [],
  useHistory: true,
  recommendFriends: true,
  recommendationDisplay: 'CARDS',
  version: 2,
  updatedAt: null,
};
const future = (ms: number) => new Date(Date.now() + ms).toISOString();
function page(): BookingRecommendationPage {
  return {
    version: 'b'.repeat(64),
    generatedAt: future(-1000),
    staleAt: future(240000),
    nextCursor: 'do-not-persist-cursor',
    personalization: 'LEARNED',
    items: [
      {
        kind: 'TRAINING',
        reasons: ['FRIEND_PLAYING'],
        cardImageUrl: 'https://example.test/untrusted',
        activity: {
          id: '11111111-2222-4333-8444-555555555555',
          kind: 'TRAINING',
          title: 'Тренировка у сетки',
          startsAt: future(120000),
          endsAt: future(600000),
          timezone: 'Europe/Moscow',
          station: { id: '22222222-2222-4333-8444-555555555555', name: 'Клуб' },
          levelRange: null,
          capacity: { total: 9, open: 2 },
          host: { role: 'TRAINER', displayName: 'Hidden host', avatarUrl: null },
          route: 'https://example.test/untrusted',
        },
      },
    ],
  };
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.localStorage.clear();
});
describe('Home event display cache', () => {
  it('only restores a public projection for the admitted origin, tenant, player and page', async () => {
    (await open())!.save(page(), preferences);
    const raw = window.localStorage.getItem(key);
    expect(raw).toContain('Тренировка у сетки');
    expect(raw).not.toMatch(
      /player-A|tenant-A|example.test|Hidden host|avatar|cursor|capacity|FRIEND_PLAYING|LEARNED|route|token|photo/iu,
    );
    for (let i = 0; i < owner.length; i++) {
      const other = [...owner];
      other[i] = 'different';
      expect((await open(other))?.snapshot).toBeNull();
    }
    expect((await open(owner, 14))?.snapshot).toBeNull();
    expect(await openHomeEvents(owner, 6, () => false)).toBeNull();
    expect((await open())?.snapshot).toMatchObject({
      display: 'CARDS',
      preferencesVersion: 2,
      cards: [
        {
          activity: {
            route: '/trainings?event=11111111-2222-4333-8444-555555555555',
            host: null,
            capacity: { open: null, total: null },
          },
        },
      ],
    });
  });
  it('retains the last good selection on partial reads but clears on authoritative empty', async () => {
    const handle = (await open())!;
    handle.save(page(), preferences);
    handle.save({ ...page(), items: [], incomplete: true }, preferences);
    expect((await open())?.snapshot?.cards).toHaveLength(1);
    handle.save({ ...page(), items: [] }, preferences);
    expect((await open())?.snapshot).toBeNull();
  });
  it('rejects stale, started and corrupted records even when storage is writable', async () => {
    const handle = (await open())!;
    handle.save({ ...page(), staleAt: future(2000) }, preferences);
    vi.advanceTimersByTime(2001);
    expect((await open())?.snapshot).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    (await open())!.save(page(), preferences);
    const raw = localStorage.getItem(key)!;
    vi.advanceTimersByTime(120001);
    expect((await open())?.snapshot).toBeNull();
    vi.setSystemTime(Date.now() - 120001);
    for (const bad of [
      '{',
      raw.replace('Europe/Moscow', 'invalid-zone'),
      raw.replace('11111111-2222', '../javascript:'),
      ' '.repeat(33000),
    ]) {
      localStorage.setItem(key, bad);
      expect((await open())?.snapshot).toBeNull();
    }
  });
  it('blocks late responses after logout, account reuse or another tab replacing the slot', async () => {
    const pending = open();
    clearHomeEvents();
    expect(await pending).toBeNull();
    const previous = (await open())!;
    clearHomeEvents();
    previous.save(page(), preferences);
    expect((await open())?.snapshot).toBeNull();
    const concurrent = (await open())!;
    localStorage.setItem(key, 'another tab');
    concurrent.save(page(), preferences);
    expect(localStorage.getItem(key)).toBe('another tab');
  });
  it('bounds time waiting for a stalled digest and ignores malformed or oversized fields', async () => {
    const handle = (await open())!;
    const invalid = page();
    const card = invalid.items[0]!;
    if (card.kind === 'GAME') throw new Error('Expected training');
    handle.save(
      {
        ...invalid,
        items: [{ ...card, activity: { ...card.activity, title: 'x'.repeat(50000) } }],
      },
      preferences,
    );
    expect(localStorage.getItem(key)!.length).toBeLessThan(100);
    vi.stubGlobal('crypto', { subtle: { digest: () => new Promise(() => undefined) } });
    const pending = open();
    await vi.advanceTimersByTimeAsync(41);
    expect(await pending).toBeNull();
  });
  it('tolerates denied storage, exceeded quota and denied crypto', async () => {
    const handle = (await open())!;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => handle.save(page(), preferences)).not.toThrow();
    vi.stubGlobal('crypto', {});
    expect(await open()).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(await open()).toBeNull();
    expect(handle.current()).toBe(false);
  });
});
