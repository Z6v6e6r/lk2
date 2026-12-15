import { describe, expect, it, vi } from 'vitest';
import { readArchivedGames } from './archive.js';
const input = {
  viewerId: '31111111-1111-4111-8111-111111111111',
  slots: [{ id: 'viewer-item', start: 1, end: 2, venue: 'Station Name', key: null }],
};
describe('private archive channel', () => {
  it('exchanges only bounded lookup hints and scores', async () => {
    const row = { status: 'PENDING_REVIEW', result: '1:6, 6:3, 2:5' };
    const send = vi
      .fn<(payload: string) => Promise<string>>()
      .mockResolvedValue(JSON.stringify([row]));
    expect((await readArchivedGames(input, send)).get('viewer-item')).toEqual(row);
    expect(send.mock.calls[0]?.[0]).not.toMatch(/Station Name|viewer-item/);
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
