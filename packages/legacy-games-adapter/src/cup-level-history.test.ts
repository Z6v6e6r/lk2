import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCupLevelHistorySource, InvalidHistoryCursor } from './cup-level-history.js';

const state = { clientId: 'client', playerKey: 'player', ownership: 'CUP_CANONICAL' };
const at = '2026-12-15T12:00:00.000Z';
const event = {
  id: 'event-00',
  occurredAt: at,
  eventType: 'GAME_RESULT_SUBMITTED_APPLIED',
  player: { key: 'player', clientId: 'client' },
  change: { before: 3.71, after: 3.72, gradeAfter: 'C+' },
  source: { kind: 'GAME', reason: 'internal' },
  actor: { name: 'hidden' },
};
function setup() {
  const states = vi.fn().mockResolvedValue([state]);
  const events = vi.fn().mockResolvedValue([event]);
  const limit = vi.fn().mockReturnThis(),
    sort = vi.fn().mockReturnThis();
  const find = vi
    .fn<
      (query: Record<string, unknown>, options: { projection: Record<string, number> }) => unknown
    >()
    .mockReturnValue({ sort, limit, toArray: events });
  const endSession = vi.fn().mockResolvedValue(undefined);
  const client = {
    startSession: vi.fn(() => ({ endSession })),
    close: vi.fn(),
    db: () => ({
      collection: (name: string) =>
        name === 'player_rating_state'
          ? { find: () => ({ limit: () => ({ toArray: states }) }) }
          : { find },
    }),
  };
  return {
    source: createCupLevelHistorySource('unused', randomBytes(32), client as never),
    states,
    events,
    find,
    limit,
    sort,
    endSession,
  };
}
describe('CUP self history', () => {
  it('reads 11 narrow records, emits 10, and resumes ties without exposing external fields', async () => {
    const { source, events, find, limit, sort } = setup();
    const tied = Array.from({ length: 11 }, (_, i) => ({
      ...event,
      id: 'event-' + String(i).padStart(2, '0'),
    }));
    events.mockResolvedValueOnce([...tied].reverse()).mockResolvedValueOnce(tied.slice(0, 10));
    const first = await source.list('t', 'u', 'client');
    expect(first.items).toHaveLength(10);
    expect(first.items[0]).toEqual({
      kind: 'GAME',
      changedAt: at,
      levelLabel: 'C+',
      levelValue: 3.72,
      previousValue: 3.71,
    });
    expect(limit).toHaveBeenCalledWith(11);
    expect(sort).toHaveBeenCalledWith({ occurredAt: -1 });
    expect(sort).toHaveBeenCalledWith({ id: 1 });
    expect(find.mock.calls[1]?.[0]).toMatchObject({ occurredAt: at, 'player.key': 'player' });
    expect(find.mock.calls[0]?.[0]).toMatchObject({
      'player.key': 'player',
    });
    expect(find.mock.calls[0]?.[0].$expr).toBeDefined();
    expect(JSON.stringify(find.mock.calls[0]?.[1].projection)).not.toMatch(
      /actor|reason|name|phone/,
    );
    const cursor = first.nextCursor!;
    expect(Buffer.from(cursor, 'base64url').toString()).not.toContain('event-09');
    events.mockResolvedValueOnce([{ ...event, id: 'event-10' }]);
    const second = await source.list('t', 'u', 'client', cursor);
    expect(second.nextCursor).toBeNull();
    expect(find.mock.calls[2]?.[0]).toMatchObject({
      'player.key': 'player',
      $or: [{ occurredAt: { $lt: at } }, { occurredAt: at, id: { $gt: 'event-09' } }],
    });
    await expect(source.list('t', 'another', 'client', cursor)).rejects.toBeInstanceOf(
      InvalidHistoryCursor,
    );
    await expect(source.list('other', 'u', 'client', cursor)).rejects.toBeInstanceOf(
      InvalidHistoryCursor,
    );
    await expect(source.list('t', 'u', 'client', cursor + 'a')).rejects.toBeInstanceOf(
      InvalidHistoryCursor,
    );
    expect(events).toHaveBeenCalledTimes(3);
  });
  it('uses only one event read on a normal page and stops on exactly ten remaining', async () => {
    const { events, source } = setup();
    const rows = Array.from({ length: 11 }, (_, i) => ({
      ...event,
      id: 'id-' + i,
      occurredAt: new Date(Date.parse(at) - i * 1000).toISOString(),
    }));
    events.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(0, 10));
    const first = await source.list('t', 'u', 'client');
    expect(first.nextCursor).toBeTruthy();
    expect(first.items).toHaveLength(10);
    expect(events).toHaveBeenCalledOnce();
    expect((await source.list('t', 'u', 'client')).nextCursor).toBeNull();
  });
  it('rejects duplicate or mismatched identities and damaged ratings', async () => {
    const { source, events, states, endSession } = setup();
    states.mockResolvedValueOnce([state, state]);
    await expect(source.list('t', 'u', 'client')).rejects.toThrow('IDENTITY');
    expect(events).not.toHaveBeenCalled();
    for (const mutation of [
      { player: { key: 'player', clientId: 'other' } },
      { change: { ...event.change, gradeAfter: 'D' } },
      { change: { ...event.change, after: 3.720001 } },
    ]) {
      events.mockResolvedValueOnce([{ ...event, ...mutation }]);
      await expect(source.list('t', 'u', 'client')).rejects.toThrow('EVENT_INVALID');
    }
    expect(endSession).toHaveBeenCalledTimes(4);
  });
  it('returns an empty result without a rating, opens the breaker on a Mongo failure', async () => {
    const { source, states, events } = setup();
    states.mockResolvedValueOnce([]);
    await expect(source.list('t', 'u', 'client')).resolves.toEqual({ items: [], nextCursor: null });
    events.mockRejectedValueOnce(Object.assign(new Error(), { name: 'MongoNetworkError' }));
    await expect(source.list('t', 'u', 'client')).rejects.toThrow();
    await expect(source.list('t', 'u', 'client')).rejects.toThrow('UNAVAILABLE');
    expect(events).toHaveBeenCalledOnce();
  });
});
