import { it, expect } from 'vitest';
import { redactPlayerNames } from './public-player-names.js';
it('redacts legacy names in profiles, chats, rosters and projections without changing message bodies or cached data', () => {
  const name = '79990000001_realm';
  const profile = { displayName: name, firstName: name, lastName: null };
  const cached = {
    profile,
    participant: profile,
    upcoming: [{ participants: [profile] }],
    messages: [{ sender: profile, body: name }],
  };
  const safe = { displayName: 'Игрок ПадлхАБ', firstName: 'Игрок ПадлхАБ', lastName: null };
  expect(redactPlayerNames(cached)).toEqual({
    profile: safe,
    participant: safe,
    upcoming: [{ participants: [safe] }],
    messages: [{ sender: safe, body: name }],
  });
  expect(cached.profile.displayName).toBe(name);
  const clean = { displayName: 'Анна Петрова' };
  expect(redactPlayerNames(clean)).toBe(clean);
});
