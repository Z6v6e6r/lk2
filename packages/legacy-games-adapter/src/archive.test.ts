import { describe, expect, it, vi } from 'vitest';
import { readArchivedGames } from './archive.js';
const input = {
  viewerId: '31111111-1111-4111-8111-111111111111',
  slots: [{ id: 'viewer-item', start: 1, end: 2, venue: 'Station Name', key: null }],
};
describe('private archive channel', () => {
  it('keeps 50 booking proofs within the socket budget and never sends local row ids', async () => {
    const slots = Array.from({ length: 50 }, () => ({
      ...input.slots[0]!,
      start: 1800000000000,
      end: 1800003600000,
      key: 'a'.repeat(64),
      booking: 'b'.repeat(64),
    }));
    await readArchivedGames({ ...input, slots }, (payload) => {
      expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(16384);
      expect(payload).not.toMatch(/Station Name|viewer-item/);
      expect(JSON.parse(payload)).toMatchObject({
        format: 'SCORECARD_V2',
        slots: Array(50).fill({ booking: 'b'.repeat(64) }),
      });
      return Promise.resolve(JSON.stringify(Array(50).fill(null)));
    });
  });
  it('exchanges only bounded lookup hints and scores', async () => {
    const row = { status: 'PENDING_REVIEW', result: '1:6, 6:3, 2:5' };
    const send = vi
      .fn<(payload: string) => Promise<string>>()
      .mockResolvedValue(JSON.stringify([row]));
    expect((await readArchivedGames(input, send)).get('viewer-item')).toEqual(row);
    expect(send.mock.calls[0]?.[0]).not.toMatch(/Station Name|viewer-item/);
    expect(send.mock.calls[0]?.[0]).toContain('SCORECARD_V1');
  });
  it.each([
    'null',
    '[]',
    '[null,null]',
    '[{"status":"CONFIRMED","result":"private"}]',
    '[{"status":"DISPUTED","result":"6:0"}]',
    '[{"status":"CONFIRMED","result":"6:0","id":1}]',
  ])('fails closed on %s', async (payload) => {
    await expect(readArchivedGames(input, () => Promise.resolve(payload))).rejects.toThrow();
  });
});

it('accepts a complete score sheet only for this viewer and otherwise preserves the score', async () => {
  const { createHash } = await import('node:crypto');
  const photoKey = createHash('sha256')
    .update('phub-local-public-clone-v1:player:' + input.viewerId)
    .digest('hex');
  const players = [photoKey, ...['a', 'b', 'c'].map((k) => k.repeat(64))].map((key) => ({
    displayName: 'Анна',
    photoKey: key,
    levelValue: 3,
  }));
  const card = { kind: 'FRIENDLY', players, slots: [[0, 1, 2, 3]] };
  const score = { result: '6:4', status: 'CONFIRMED' };
  const lookup = (sheet: unknown) =>
    readArchivedGames(input, () =>
      Promise.resolve(JSON.stringify([{ ...score, card: sheet }])),
    ).then((map) => map.get('viewer-item'));
  expect((await lookup(card))?.card?.sets).toEqual([{ teamA: 6, teamB: 4, slots: [0, 1, 2, 3] }]);
  expect((await lookup(card))?.card?.viewerSlot).toBe(0);
  expect((await lookup({ ...card, players: [...players].reverse() }))?.card?.viewerSlot).toBe(3);
  for (const invalid of [
    { ...card, slots: [[0, 1, 2, 2]] },
    { ...card, slots: [] },
    { ...card, slots: [[0, 1, 2, 4]] },
    { ...card, players: players.map((p) => ({ ...p, displayName: '@secret' })) },
    { ...card, players: players.map((p) => ({ ...p, phone: 'private' })) },
    { ...card, players: [...players.slice(1), { ...players[0], photoKey: 'd'.repeat(64) }] },
  ])
    expect(await lookup(invalid)).toEqual(score);
});
