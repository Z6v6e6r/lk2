import { randomUUID as uid } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { OpenOptions } from '../open-seats/contract.js';
import { scenario } from '../share-settlement/scenario.test-fixture.js';
import { readPlayerDay, readShiftDay, type OpenDaySession } from './directory.js';

const day = '2027-01-11';
const start = () => new Date(day + 'T00:00:00+03:00');
const row = () => ({ gameId: uid(), courtId: uid(), startsAt: start(), rosterVersion: 4 });
function setup(rows: unknown[] = [row()]) {
  const s = scenario();
  const { tenantId, stationId } = s.tx.book.binding;
  const auth = {
    actorId: s.organizer.actorId,
    tenantId,
    tenantKey: 'sandbox',
    stationId,
    permission: 'games.play' as const,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    grantId: uid(),
  };
  const current: OpenDaySession = () => Promise.resolve(auth);
  const staff: OpenDaySession = () =>
    Promise.resolve({ ...auth, permission: 'game_sales.roster.read' });
  const query = vi.fn((sql: string, params?: unknown[]) => {
    if (sql.includes('from games.open_rosters')) expect(params?.length).toBe(6);
    if (sql.includes('from games.open_rosters'))
      return Promise.resolve({ rows, rowCount: rows.length });
    return Promise.resolve({ rows: [{ ok: 1 }], rowCount: 1 });
  });
  const connect = vi.fn(() => Promise.resolve({ query, release: vi.fn() }));
  const options = {
    environment: 'local',
    pool: { connect } as unknown as Pool,
    port: s.seat(1).source.port,
  } as OpenOptions;
  return { auth, current, staff, options, query, connect };
}
describe('D10 Moscow shift and personal directory', () => {
  it('returns only revisioned references for the player, with a bounded lifetime', async () => {
    const r = row();
    const { auth, options, current, query } = setup([r]);
    const before = Date.now();
    const v = await readPlayerDay(options, current, day);
    expect(v.games).toEqual([{ gameId: r.gameId, rosterVersion: 4 }]);
    expect(v.access).toEqual({
      tenantId: auth.tenantId,
      grantId: auth.grantId,
      userId: auth.actorId,
    });
    expect(Date.parse(v.freshUntil)).toBeGreaterThan(before);
    expect(Date.parse(v.freshUntil)).toBeLessThanOrEqual(Date.now() + 30_000);
    const request = query.mock.calls.find(([sql]) => sql.includes('from games.open_rosters'));
    expect(request?.[1]).toEqual([
      auth.tenantId,
      auth.stationId,
      start(),
      new Date('2027-01-11T21:00:00Z'),
      false,
      auth.actorId,
    ]);
  });
  it('binds a complete list to the station and actor without returning session credentials', async () => {
    const r = row();
    const { auth, staff, options } = setup([r]);
    expect(await readShiftDay(options, staff, day)).toEqual({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      stationId: auth.stationId,
      complete: true,
      day,
      items: [{ ...r, startsAt: start().toISOString() }],
    });
  });
  it('distinguishes an empty calendar from overflow', async () => {
    const { options, staff } = setup([]);
    expect((await readShiftDay(options, staff, day)).items).toEqual([]);
    const hundred = setup(Array.from({ length: 100 }, row));
    expect((await readShiftDay(hundred.options, hundred.staff, day)).items).toHaveLength(100);
  });
  it('checks role, dates, expiry and environment before connecting', async () => {
    const { options, staff, current, auth, connect } = setup();
    await expect(readPlayerDay(options, staff, day)).rejects.toThrow();
    await expect(readShiftDay(options, current, day)).rejects.toThrow();
    await expect(readShiftDay(options, () => Promise.resolve(null), day)).rejects.toThrow();
    await expect(readPlayerDay(options, current, '2027-02-29')).rejects.toThrow();
    await expect(
      readPlayerDay({ ...options, environment: 'production' as 'local' }, current, day),
    ).rejects.toThrow();
    auth.expiresAt = new Date(0).toISOString();
    await expect(readPlayerDay(options, current, day)).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
  it.each(['grantId', 'actorId', 'stationId', 'tenantId'] as const)(
    'rejects a changed %s on return',
    async (key) => {
      const { auth, options } = setup();
      let n = 0;
      await expect(
        readPlayerDay(
          options,
          () => Promise.resolve(++n === 1 ? auth : { ...auth, [key]: uid() }),
          day,
        ),
      ).rejects.toThrow();
    },
  );
  it('never silently truncates, leaks unexpected fields or merges duplicate records', async () => {
    const r = row();
    for (const rows of [
      Array.from({ length: 101 }, row),
      [r, r],
      [{ ...r, privateField: 'unsafe' }],
      [{ ...r, startsAt: new Date('2027-01-11T21:00:00Z') }],
      [{ ...r, rosterVersion: 0 }],
    ]) {
      const { options, staff } = setup(rows);
      await expect(readShiftDay(options, staff, day)).rejects.toThrow();
    }
  });
});
