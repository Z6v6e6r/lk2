import { describe, expect, it } from 'vitest';

import {
  cupSupportHandoffDestination,
  readCupSupportHandoffDraft,
} from './cup-support-staging-handoff.js';
import {
  readPushAttribution,
  rememberAuthContinuation,
  safeCommunityReturnTo,
  takeAuthContinuation,
} from './push-opt-in.js';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
    },
  };
}

describe('safeCommunityReturnTo', () => {
  it('accepts the fixed PadlHub community destinations', () => {
    const community = 'https://padlhub.ru/lk_new?authMode=viva&openCommunity=community_1';
    expect(safeCommunityReturnTo(community)).toBe(new URL(community).toString());
    const reserve = 'https://padlhub.su/lk/padel-jump-exhibition-aaaaaaaa/padel-jump-race.html';
    expect(safeCommunityReturnTo(reserve)).toBe(reserve);
  });

  it('rejects every other redirect target', () => {
    for (const value of [
      null,
      '',
      'https://evil.example/community',
      'http://padlhub.ru/lk_new',
      '//padlhub.ru/lk_new',
      'javascript:alert(1)',
      'https://user:pass@padlhub.ru/lk_new',
      'https://padlhub.ru.evil.example/lk_new',
      'https://padlhub.su/other',
      'https://padlhub.ru/lk_new#fragment',
      'https://padlhub.ru/' + 'a'.repeat(2_100),
    ]) {
      expect(safeCommunityReturnTo(value)).toBeNull();
    }
  });
});

describe('push attribution', () => {
  it('reads only the bounded source slug and a control-free community marker', () => {
    expect(
      readPushAttribution(
        '?returnTo=https%3A%2F%2Fpadlhub.ru%2Flk_new&source=korp-sport-2026&community=community_1794221739126_%D0%BA%D0%BE%D1%80%D0%BF%D1%81%D0%BF%D0%BE%D1%80%D1%82',
      ),
    ).toEqual({
      source: 'korp-sport-2026',
      community: 'community_1794221739126_корпспорт',
    });
    expect(readPushAttribution('?source=KORP-SPORT&community=')).toEqual({});
    expect(readPushAttribution('?source=ok&community=' + 'x'.repeat(201))).toEqual({
      source: 'ok',
    });
    expect(readPushAttribution('?source=' + 'a'.repeat(81))).toEqual({});
  });
});

describe('auth continuation', () => {
  it('stores and restores only the internal push opt-in path once', () => {
    const storage = memoryStorage();
    rememberAuthContinuation('https://lk2.padlhub.su/push?returnTo=abc', storage, 1_000);
    expect(takeAuthContinuation(storage, 2_000)).toBe('/push?returnTo=abc');
    expect(takeAuthContinuation(storage, 2_000)).toBeNull();
  });

  it.each(['/profile/level-history', '/profile/games', '/profile/leagues'])(
    'returns to %s once without persisting any player identifier or query',
    (path) => {
      const storage = memoryStorage();
      const url = 'https://lk2.padlhub.su' + path;
      rememberAuthContinuation(url, storage, 1_000);
      expect(takeAuthContinuation(storage, 2_000)).toBe(path);
      expect(takeAuthContinuation(storage, 2_000)).toBeNull();
      for (const suffix of ['?view=other', '?userId=other', '/other']) {
        rememberAuthContinuation(url + suffix, storage, 1_000);
        expect(takeAuthContinuation(storage, 2_000)).toBeNull();
      }
    },
  );

  it('does not store other routes', () => {
    const storage = memoryStorage();
    rememberAuthContinuation('https://lk2.padlhub.su/notifications', storage, 1_000);
    expect(takeAuthContinuation(storage, 2_000)).toBeNull();
  });

  it('restores a validated CUP draft after sign-in without accepting other origins or query fields', () => {
    const storage = memoryStorage();
    const draft = '67a945d8-a42b-4ae2-935a-327c371ec2e4';
    const path = `/?cupSupportIntake=${draft}`;
    const exact = new URL(path, 'https://lk2.padlhub.su');
    expect(readCupSupportHandoffDraft(exact)).toBe(draft);
    rememberAuthContinuation(exact.href, storage, 1_000);
    expect(takeAuthContinuation(storage, 2_000)).toBe(path);
    expect(takeAuthContinuation(storage, 2_000)).toBeNull();

    for (const invalid of [
      new URL(path, 'https://other.example'),
      new URL(`${path}&returnTo=https://other.example`, exact),
      new URL(`${path}&cupSupportIntake=${draft}`, exact),
      new URL(`/?cupSupportIntake=${draft.toUpperCase()}`, exact),
    ]) {
      expect(readCupSupportHandoffDraft(invalid)).toBeUndefined();
      rememberAuthContinuation(invalid.href, storage, 1_000);
      expect(takeAuthContinuation(storage, 2_000)).toBeNull();
    }
  });

  it('puts the proof only in the fragment of the fixed CUP HTTPS destination', () => {
    expect(cupSupportHandoffDestination('a.b.c')).toBe(
      'https://stg-support.tsup.space/intake#cupProof=a.b.c',
    );
    expect(() => cupSupportHandoffDestination('https://other.example')).toThrow();
    expect(() => cupSupportHandoffDestination('a.b.c&redirect=https://other.example')).toThrow();
  });

  it('expires stale continuations and ignores malformed records', () => {
    const storage = memoryStorage();
    rememberAuthContinuation('https://lk2.padlhub.su/push', storage, 1_000);
    expect(takeAuthContinuation(storage, 1_000 + 21 * 60 * 1000)).toBeNull();
    storage.setItem(
      'phub.pushOptIn.authContinuation.v1',
      JSON.stringify({ path: '//evil', at: 1_000 }),
    );
    expect(takeAuthContinuation(storage, 2_000)).toBeNull();
    storage.setItem('phub.pushOptIn.authContinuation.v1', 'not-json');
    expect(takeAuthContinuation(storage, 2_000)).toBeNull();
  });
});

it('restores internal game, tournament and friend links once, never other origins or untrusted keys', () => {
  const storage = memoryStorage();
  const id = '6a81e965-c508-4321-812c-4be323606a70';
  for (const path of [
    '/profile/' + id,
    '/games/' + id + '?invitationId=' + id,
    '/tournaments?event=' + id,
    '/trainings?event=' + id,
    '/chats/new?recipientUserId=' + id,
  ]) {
    rememberAuthContinuation('https://lk2.padlhub.su' + path, storage);
    expect(takeAuthContinuation(storage)).toBe(path);
    expect(takeAuthContinuation(storage)).toBeNull();
  }
  for (const href of [
    'https://outside.example/profile/' + id,
    'https://lk2.padlhub.su/profile/' + id + '?redirect=outside',
    'https://lk2.padlhub.su/profile/' + id + '?token=secret',
    'https://lk2.padlhub.su/push-unsafe',
  ]) {
    rememberAuthContinuation(href, storage);
    expect(takeAuthContinuation(storage)).toBeNull();
  }
});
