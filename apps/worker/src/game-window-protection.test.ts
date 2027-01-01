import { randomUUID } from 'node:crypto';
import { it, expect, vi, afterEach } from 'vitest';
import type { Pool } from 'pg';
import {
  VivaProtectionReader,
  historicalBlockMarker,
  inspectHistoricalBreak,
  verifyPreblockedWindow,
} from '@phub/viva-adapter';
import { inspectSaleWindow, reconcileSaleWindow } from './game-window-protection.js';
const w = {
  tenantId: randomUUID(),
  stationId: randomUUID(),
  courtId: randomUUID(),
  intervalId: randomUUID(),
  poolVersion: 1,
  mappingVersion: 1,
  startsAt: '2099-01-02T18:00:00+03:00',
  endsAt: '2099-01-02T19:30:00+03:00',
};
const id = randomUUID(),
  studioId = randomUUID(),
  roomId = randomUUID();
const binding = { ...w, studioId, roomId, proofIds: [id] };
const single = { id, studioId, roomId, timeFrom: w.startsAt, timeTo: w.endsAt, canceled: false };
const listing = { complete: true, nextCursor: null, total: 1, items: [single] };
const request = {
  window: w,
  expectedVersion: 0,
  evidenceId: randomUUID(),
  protectionMode: 'PREBLOCKED' as const,
};
const grant = {
  tenantId: w.tenantId,
  actorId: randomUUID(),
  stationId: w.stationId,
  grant: 'game_sales.protection.reconcile' as const,
  expiresAt: w.startsAt,
  correlationId: randomUUID(),
};
const proof = {
  window: w,
  evidenceId: request.evidenceId,
  observedAt: '2099-01-01T10:00:00Z',
  validUntil: '2099-01-01T11:00:00Z',
  lk1: 'EXCLUDED',
  lunda: 'EXCLUDED',
  desk: 'EXCLUDED',
  other: 'EXCLUDED',
};
const now = Date.parse(proof.observedAt);
afterEach(() => vi.useRealTimers());
it('requires full contiguous coverage including adjacent fragments', () => {
  const cut = '2099-01-02T19:00:00+03:00',
    id2 = randomUUID();
  const b = { ...binding, proofIds: [id, id2] };
  const one = { ...single, timeTo: cut },
    two = { ...single, id: id2, timeFrom: cut };
  expect(verifyPreblockedWindow(w, b, [two, one])).toBe('VERIFIED');
  expect(
    verifyPreblockedWindow(w, b, [{ ...two, timeFrom: '2099-01-02T19:01:00+03:00' }, one]),
  ).toBe('LOST');
  expect(verifyPreblockedWindow(w, b, [single, two])).toBe('CONFLICT');
});
it.each(
  [
    [],
    [single, single],
    [{ ...single, canceled: true }],
    [{ ...single, isCancelled: true }],
    [{ ...single, studioId: randomUUID() }],
    [{ ...single, roomId: randomUUID() }],
    [{ ...single, roomPartGroupId: id }],
    [{ ...single, resources: [id] }],
    [{ ...single, status: 'DELETED' }],
    Array(1000).fill(single),
    null,
  ].map((payload) => ({ payload })),
)('rejects lost, malformed, compound and duplicate blocks %#', ({ payload }) => {
  expect(verifyPreblockedWindow(w, binding, payload)).not.toBe('VERIFIED');
});
it('does not trust an isolated Viva response or another tenant', async () => {
  const observe = vi.fn(() => Promise.resolve('VERIFIED' as const));
  for (const d of [
    { lk1: 'OPEN' },
    { lunda: 'UNKNOWN' },
    { desk: null },
    { other: undefined },
    { window: { ...w, poolVersion: 2 } },
    { evidenceId: id },
    { validUntil: proof.observedAt },
  ]) {
    expect(
      (await inspectSaleWindow(request, grant, binding, { ...proof, ...d }, { observe }, () => now))
        .state,
    ).toBe('UNKNOWN');
  }
  await expect(
    inspectSaleWindow(request, { ...grant, tenantId: id }, binding, proof, { observe }, () => now),
  ).rejects.toThrow('PROTECTION_FORBIDDEN');
  expect(observe).not.toHaveBeenCalled();
});
it('bounds proof age, detects expiry while waiting and never writes to the provider', async () => {
  const read = vi.fn(() => Promise.resolve(listing));
  const source = new VivaProtectionReader(w.tenantId, read, vi.fn());
  expect(
    (
      await inspectSaleWindow(request, grant, binding, proof, source, () => now)
    ).validUntil.getTime(),
  ).toBe(now + 300000);
  const clock = vi
    .fn()
    .mockReturnValueOnce(now)
    .mockReturnValue(now + 300001);
  expect((await inspectSaleWindow(request, grant, binding, proof, source, clock)).state).toBe(
    'UNKNOWN',
  );
  expect(await source.observe(w, { ...binding, tenantId: id })).toBe('CONFLICT');
  expect(read).toHaveBeenCalledTimes(2);
});
it('times out once, suppresses provider details, opens and recovers after cooldown', async () => {
  vi.useFakeTimers();
  const metric = vi.fn();
  const read = vi
    .fn<() => Promise<unknown>>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockRejectedValueOnce(Error('private'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(listing);
  const reader = new VivaProtectionReader(w.tenantId, read, metric);
  const pending = reader.observe(w, binding);
  await vi.advanceTimersByTimeAsync(3001);
  expect(await pending).toBe('UNKNOWN');
  for (let i = 0; i < 3; i++) expect(await reader.observe(w, binding)).toBe('UNKNOWN');
  expect(read).toHaveBeenCalledTimes(3);
  expect(metric).toHaveBeenLastCalledWith('OPEN');
  await vi.advanceTimersByTimeAsync(30001);
  expect(await reader.observe(w, binding)).toBe('VERIFIED');
});
it('requires the original owner, receipt, marker, exact times and explicit removal evidence', () => {
  const a = {
    ownerId: randomUUID(),
    originId: randomUUID(),
    studioId,
    roomId,
    revision: 1,
    startsAt: w.startsAt,
    endsAt: w.endsAt,
  };
  const r = { ...a, providerId: id, action: 'placed' as const };
  const block = { ...single, title: '', comment: historicalBlockMarker(a.ownerId, a.originId) };
  const check = (payload: unknown) => inspectHistoricalBreak(a, r, payload);
  expect(check([block])).toBe('PRESENT');
  expect(check([{ ...block, title: 'manually edited' }])).toBe('CONFLICT');
  expect(check([{ ...block, comment: 'permanent' }])).toBe('CONFLICT');
  expect(check([block, { ...block, id: randomUUID() }])).toBe('CONFLICT');
  expect(check([])).toBe('LOST');
  expect(inspectHistoricalBreak(a, { ...r, ownerId: id }, [block])).toBe('CONFLICT');
  expect(inspectHistoricalBreak(a, { ...r, providerId: null }, [block])).toBe('ORPHAN');
  expect(inspectHistoricalBreak(a, { ...r, providerId: null }, [])).toBe('UNKNOWN');
  expect(inspectHistoricalBreak(a, { ...r, action: 'removed' }, [])).toBe('REMOVED');
  expect(inspectHistoricalBreak(a, { ...r, action: 'removed' }, [block])).toBe('CONFLICT');
});
it('persists unknown on an outage, deduplicates replay and rolls back an audit failure', async () => {
  const statements: string[] = [];
  let replay: unknown,
    fail = false;
  const pool = {
    connect: () =>
      Promise.resolve({
        release() {},
        query(sql: string, params: unknown[]) {
          statements.push(sql);
          if (sql.startsWith('select revision')) return { rows: [], rowCount: 0 };
          if (sql.startsWith('select c.aggregate_version'))
            return { rowCount: replay ? 1 : 0, rows: replay ? [replay] : [] };
          if (sql.startsWith('insert into games.sale_protection'))
            expect(params[4]).toBe('UNKNOWN');
          if (sql.startsWith('insert into games.sale_commands'))
            replay = { payload_digest: params[4], revision: params[6] };
          if (sql.startsWith('insert into audit.audit_log') && fail)
            throw new Error('test failure');
          return { rows: [{}], rowCount: 1 };
        },
      }),
  } as unknown as Pool;
  const observe = vi.fn<() => Promise<'UNKNOWN'>>().mockResolvedValue('UNKNOWN');
  const fresh = { ...proof, observedAt: new Date(Date.now() - 1000).toISOString() };
  const call = () => reconcileSaleWindow(pool, grant, request, binding, fresh, { observe });
  const a = await call();
  expect(await call()).toEqual(a);
  await expect(
    reconcileSaleWindow(pool, { ...grant, actorId: id }, request, binding, fresh, { observe }),
  ).rejects.toThrow('PROTECTION_CONFLICT');
  await expect(
    reconcileSaleWindow(pool, grant, request, { ...binding, roomId: id }, fresh, { observe }),
  ).rejects.toThrow('PROTECTION_CONFLICT');
  expect(observe).toHaveBeenCalledTimes(1);
  expect(statements.filter((s) => s.startsWith('insert into games.sale_protection'))).toHaveLength(
    1,
  );
  expect(statements.some((s) => s.startsWith('insert into audit.outbox_events'))).toBe(true);
  fail = true;
  replay = undefined;
  await expect(call()).rejects.toThrow('test failure');
  expect(statements.at(-1)).toBe('rollback');
});
it.each([
  { isDeleted: true },
  { archivedAt: '2099-01-01' },
  { room: { id: roomId, hidden: true } },
])('refuses unknown flags before certifying %#', (extra) => {
  expect(verifyPreblockedWindow(w, binding, [{ ...single, ...extra }])).toBe('UNKNOWN');
});

it.each([{ timeFrom: '2099-01-02T17:59:00+03:00' }, { timeTo: '2099-01-02T19:31:00+03:00' }])(
  'rejects a longer reservation touching a neighbouring interval %#',
  async (delta) => {
    const read = () => Promise.resolve({ ...listing, items: [{ ...single, ...delta }] });
    const reader = new VivaProtectionReader(w.tenantId, read, vi.fn());
    expect(await reader.observe(w, binding)).toBe('CONFLICT');
  },
);
it.each(
  [
    [single],
    { ...listing, complete: false },
    { ...listing, nextCursor: 'next' },
    { ...listing, total: 2 },
    { ...listing, total: 0 },
    { ...listing, total: 1, items: [] },
  ].map((payload) => ({ payload })),
)('requires independent evidence of a complete listing %#', async ({ payload }) => {
  const reader = new VivaProtectionReader(w.tenantId, () => Promise.resolve(payload), vi.fn());
  expect(await reader.observe(w, binding)).toBe('UNKNOWN');
});

it.each(['fresh', 'missing', 'predates-release', 'raced', 'incomplete'])(
  'binds persisted coverage to the physical releases: %s',
  async (mode) => {
    const stamp = new Date(Date.now() - 1000).toISOString();
    const channels = ['lk1', 'partners', 'cup', 'web', 'desk', 'events', 'queues', 'lk2'].map(
      (channel) => ({
        channel,
        complete: true,
        window: w,
        evidenceId: request.evidenceId,
        sourceRevision: '1',
        nextCursor: null,
        includesLunda: true,
        includesCompoundBookings: true,
        observedAt: stamp,
        validUntil: new Date(Date.now() + 60000).toISOString(),
        total: 1,
        intervals: [{ startsAt: w.startsAt, endsAt: w.endsAt, state: 'blocked' }],
      }),
    );
    if (mode === 'incomplete') channels.pop();
    let snapshots = 0;
    let audit: unknown;
    const pool = {
      connect: () =>
        Promise.resolve({
          release() {},
          query(sql: string, params: unknown[]) {
            if (sql.startsWith('select revision') || sql.startsWith('select c.aggregate_version'))
              return { rows: [], rowCount: 0 };
            if (sql.startsWith('select h.fingerprint')) {
              expect(params[4]).toBe(stamp);
              snapshots++;
              if (mode === 'missing') return { rows: [], rowCount: 0 };
              return {
                rows: [
                  {
                    fingerprint: mode === 'raced' && snapshots > 1 ? 'second' : 'first',
                    fresh: mode !== 'predates-release',
                  },
                ],
                rowCount: 1,
              };
            }
            if (sql.startsWith('insert into audit.audit_log')) audit = params[5];
            return { rows: [{}], rowCount: 1 };
          },
        }),
    } as unknown as Pool;
    const observe = vi.fn<() => Promise<'VERIFIED'>>().mockResolvedValue('VERIFIED');
    const pending = reconcileSaleWindow(pool, grant, request, binding, channels, { observe });
    if (mode === 'raced') {
      await expect(pending).rejects.toThrow('PROTECTION_STALE');
      expect(audit).toBeUndefined();
    } else {
      await pending;
      if (mode === 'fresh')
        expect(audit).toMatchObject({
          state: 'VERIFIED',
          releaseFingerprint: 'first',
          channelsFrom: stamp,
        });
      else {
        expect(audit).toMatchObject({ state: 'UNKNOWN' });
        expect(audit).not.toHaveProperty('releaseFingerprint');
      }
    }
    expect(observe).toHaveBeenCalledTimes(mode === 'fresh' || mode === 'raced' ? 1 : 0);
  },
);

it.each(['whole', 'one-second-gap', 'tail-offer', 'wrong-binding', 'summary', 'second-release'])(
  'covers the full server turnover before persisting a proof: %s',
  async (mode) => {
    const at = new Date(Date.now() - 1000).toISOString();
    const endsAt = new Date(Date.parse(w.endsAt) + 15 * 60000).toISOString();
    const window = { ...w, endsAt };
    const info = {
      window,
      evidenceId: request.evidenceId,
      observedAt: at,
      validUntil: new Date(Date.now() + 60000).toISOString(),
    };
    const channels = ['lk1', 'partners', 'cup', 'web', 'desk', 'events', 'queues', 'lk2'].map(
      (channel) => {
        const intervals = [
          { startsAt: w.startsAt, endsAt: w.endsAt, state: 'blocked' },
          {
            startsAt:
              mode === 'one-second-gap' && channel === 'lk2'
                ? new Date(Date.parse(w.endsAt) + 1000).toISOString()
                : w.endsAt,
            endsAt,
            state: mode === 'tail-offer' && channel === 'partners' ? 'offer' : 'blocked',
          },
        ];
        return {
          ...info,
          channel,
          complete: true,
          sourceRevision: '2',
          nextCursor: null,
          total: 2,
          includesLunda: true,
          includesCompoundBookings: true,
          intervals,
        };
      },
    );
    const input = mode === 'summary' ? { ...proof, ...info } : channels;
    const bound = mode === 'wrong-binding' ? binding : { ...binding, endsAt };
    let history = 0;
    let audit: unknown, command: unknown;
    const pool = {
      connect: () =>
        Promise.resolve({
          release() {},
          query(sql: string, params: unknown[]) {
            if (sql.startsWith('select revision') || sql.startsWith('select c.aggregate_version'))
              return { rows: [], rowCount: 0 };
            if (sql.startsWith('select h.fingerprint')) {
              expect(params[6]).toBe(w.endsAt);
              expect(params[9]).toBe(15);
              history++;
              return {
                rows: [
                  {
                    fingerprint: mode === 'second-release' && history === 2 ? 'changed' : null,
                    fresh: true,
                  },
                ],
                rowCount: 1,
              };
            }
            if (sql.startsWith('insert into games.sale_commands')) command = params[5];
            if (sql.startsWith('insert into audit.audit_log')) audit = params[5];
            return { rows: [{}], rowCount: 1 };
          },
        }),
    } as unknown as Pool;
    const reader = new VivaProtectionReader(
      w.tenantId,
      () => Promise.resolve({ ...listing, items: [{ ...single, timeTo: endsAt }] }),
      vi.fn(),
    );
    const observe = vi.spyOn(reader, 'observe');
    const pending = reconcileSaleWindow(pool, grant, request, bound, input, reader, 15);
    if (mode === 'second-release') {
      await expect(pending).rejects.toThrow('PROTECTION_STALE');
      expect(command).toBeUndefined();
      expect(audit).toBeUndefined();
      return;
    }
    await pending;
    if (mode === 'whole') {
      expect(observe).toHaveBeenCalledWith(window, bound);
      expect(audit).toMatchObject({
        state: 'VERIFIED',
        bufferMinutes: 15,
        channelsFrom: at,
        releaseFingerprint: null,
      });
    } else {
      if (mode !== 'wrong-binding') expect(observe).not.toHaveBeenCalled();
      expect(audit).not.toMatchObject({ state: 'VERIFIED' });
      expect(audit).not.toHaveProperty('bufferMinutes');
    }
  },
);
it.each([-1, 1.5, 1441, Number.NaN])(
  'rejects invalid turnover before reading data: %s',
  async (minutes) => {
    const pool = { connect: vi.fn() };
    await expect(
      reconcileSaleWindow(
        pool as unknown as Pool,
        grant,
        request,
        binding,
        proof,
        { observe: vi.fn() },
        minutes,
      ),
    ).rejects.toThrow();
    expect(pool.connect).not.toHaveBeenCalled();
  },
);
