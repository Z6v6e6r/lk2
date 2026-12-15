import { describe, expect, it, vi } from 'vitest';
import { createCupLevelHistorySource, InvalidHistoryCursor } from './cup-level-history.js';

const viewer = '31111111-1111-4111-8111-111111111111';
const state = { clientId: viewer, playerKey: 'player', ownership: 'CUP_CANONICAL' };
const at = '2026-12-15T12:00:00.000Z';
const event = {
  id: 'event-00',
  occurredAt: at,
  eventType: 'GAME_RESULT_SUBMITTED_APPLIED',
  player: { key: 'player', clientId: viewer },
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
  const readerPath = '../../../deploy/history-read/read.js';
  const transport = async (payload: string) => {
    const { read } = (await import(readerPath)) as {
      read: (db: unknown, request: unknown) => Promise<unknown>;
    };
    return JSON.stringify(await read(client, JSON.parse(payload)));
  };
  return {
    source: createCupLevelHistorySource(transport),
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
    const first = await source.list('t', 'u', 'mapping', viewer);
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
    const second = await source.list('t', 'u', 'mapping', viewer, cursor);
    expect(second.nextCursor).toBeNull();
    expect(find.mock.calls[2]?.[0]).toMatchObject({
      'player.key': 'player',
      $or: [{ occurredAt: { $lt: at } }, { occurredAt: at, id: { $gt: 'event-09' } }],
    });
    await expect(source.list('t', 'another', 'mapping', viewer, cursor)).rejects.toBeInstanceOf(
      InvalidHistoryCursor,
    );
    await expect(source.list('other', 'u', 'mapping', viewer, cursor)).rejects.toBeInstanceOf(
      InvalidHistoryCursor,
    );
    await expect(source.list('t', 'u', 'mapping', viewer, cursor + 'a')).rejects.toBeInstanceOf(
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
    const first = await source.list('t', 'u', 'mapping', viewer);
    expect(first.nextCursor).toBeTruthy();
    expect(first.items).toHaveLength(10);
    expect(events).toHaveBeenCalledOnce();
    expect((await source.list('t', 'u', 'mapping', viewer)).nextCursor).toBeNull();
  });
  it('rejects duplicate or mismatched identities and damaged ratings', async () => {
    const { source, events, states, endSession } = setup();
    states.mockResolvedValueOnce([state, state]);
    await expect(source.list('t', 'u', 'mapping', viewer)).rejects.toThrow('IDENTITY');
    expect(events).not.toHaveBeenCalled();
    expect(endSession).toHaveBeenCalledOnce();
    for (const mutation of [
      { player: { key: 'player', clientId: 'other' } },
      { change: { ...event.change, gradeAfter: 'invalid' } },
      { change: { ...event.change, after: 3.720001 } },
    ]) {
      const attempt = setup();
      attempt.events.mockResolvedValueOnce([{ ...event, ...mutation }]);
      await expect(attempt.source.list('t', 'u', 'mapping', viewer)).rejects.toThrow(
        'EVENT_INVALID',
      );
      expect(attempt.endSession).toHaveBeenCalledOnce();
    }
  });

  it('regrades only known legacy tournament D scores and never modifies a ledger value', async () => {
    const { source, events } = setup();
    const change = { before: 2.4, after: 2.51, gradeAfter: 'D' };
    const old = {
      ...event,
      change,
      eventType: 'TOURNAMENT_RATING_FINALIZED',
      source: { domain: 'TOURNAMENT' },
      formula: { version: 'tournament-rating-v1' },
    };
    events.mockResolvedValueOnce([
      old,
      {
        ...old,
        id: 'boot',
        eventType: 'RATING_BOOTSTRAPPED_FROM_TOURNAMENT',
        source: { domain: 'TOURNAMENT_BOOTSTRAP' },
        formula: null,
        change: { ...change, before: null },
      },
    ]);
    const page = await source.list('t', 'u', 'mapping', viewer);
    expect(page.items.map((row) => [row.levelLabel, row.levelValue])).toEqual([
      ['D+', 2.51],
      ['D+', 2.51],
    ]);
    expect(change.gradeAfter).toBe('D');
    for (const invalid of [
      { ...event, change },
      { ...old, formula: { version: 'other' } },
      { ...old, change: { ...change, after: 3.72 } },
    ]) {
      events.mockResolvedValueOnce([invalid]);
      await expect(source.list('t', 'u', 'mapping', viewer)).rejects.toThrow('GRADE_INVALID');
    }
  });
  it('rejects remaps, forged positions and extra selectors before database reads', async () => {
    const { source, events } = setup();
    events.mockResolvedValueOnce(
      Array.from({ length: 11 }, (_, i) => ({
        ...event,
        id: 'id-' + i,
        occurredAt: new Date(Date.parse(at) - i * 1000).toISOString(),
      })),
    );
    const first = await source.list('t', 'u', 'mapping', viewer);
    await expect(
      source.list('t', 'u', 'new-mapping', viewer, first.nextCursor!),
    ).rejects.toBeInstanceOf(InvalidHistoryCursor);
    await expect(source.list('t', 'u', 'mapping', 'bad')).rejects.toThrow('IDENTITY');
    expect(events).toHaveBeenCalledOnce();
  });
  it('bounds parallel reads, handles empty sockets and rejects extra rows', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = createCupLevelHistorySource(async () => {
      await pending;
      return JSON.stringify({ items: [], next: null });
    });
    const runs = Array.from({ length: 4 }, () => slow.list('t', 'u', 'mapping', viewer));
    await expect(slow.list('t', 'u', 'mapping', viewer)).rejects.toThrow('UNAVAILABLE');
    release();
    await Promise.all(runs);
    const empty = vi.fn().mockResolvedValue('');
    const reader = createCupLevelHistorySource(empty);
    for (let i = 0; i < 2; i++)
      await expect(reader.list('t', 'u', 'mapping', viewer)).rejects.toThrow('UNAVAILABLE');
    expect(empty).toHaveBeenCalledOnce();
    const tooMany = createCupLevelHistorySource(() =>
      Promise.resolve(JSON.stringify({ items: Array(11).fill({}), next: null })),
    );
    await expect(tooMany.list('t', 'u', 'mapping', viewer)).rejects.toThrow('PAGE_INVALID');
  });
  it('returns an empty result without a rating and backs off on socket failure', async () => {
    const { source, states } = setup();
    states.mockResolvedValueOnce([]);
    await expect(source.list('t', 'u', 'mapping', viewer)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    const transport = vi.fn().mockRejectedValue(new Error('archive timeout'));
    const failing = createCupLevelHistorySource(transport);
    await expect(failing.list('t', 'u', 'mapping', viewer)).rejects.toThrow('archive timeout');
    await expect(failing.list('t', 'u', 'mapping', viewer)).rejects.toThrow('UNAVAILABLE');
    expect(transport).toHaveBeenCalledOnce();
  });
});
