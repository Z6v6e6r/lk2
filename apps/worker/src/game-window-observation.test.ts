import { createHash, randomUUID as uid } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createIntervalObservation, createWindowObservation } from './game-window-observation.js';

const w = {
  tenantId: uid(),
  stationId: uid(),
  courtId: uid(),
  intervalId: uid(),
  mappingVersion: 1,
  poolVersion: 1,
  startsAt: '2099-01-11T10:00:00+03:00',
  endsAt: '2099-01-11T11:30:00+03:00',
};
const binding = { ...w, studioId: uid(), roomId: uid(), proofIds: [uid()] };
const entry = {
  id: binding.proofIds[0],
  studioId: binding.studioId,
  roomId: binding.roomId,
  canceled: false,
  timeFrom: w.startsAt,
  timeTo: w.endsAt,
};
const request = {
  window: w,
  expectedVersion: 0,
  evidenceId: uid(),
  protectionMode: 'PREBLOCKED' as const,
};
const grant = {
  tenantId: w.tenantId,
  actorId: uid(),
  stationId: w.stationId,
  grant: 'game_sales.protection.reconcile' as const,
  expiresAt: w.startsAt,
  correlationId: uid(),
};
function fixture(observeWith: typeof createWindowObservation = createWindowObservation) {
  const at = Date.now();
  const evidence = {
    window: w,
    evidenceId: request.evidenceId,
    observedAt: new Date(at).toISOString(),
    validUntil: new Date(at + 60000).toISOString(),
    includesLunda: true,
    channels: ['lk1', 'partners', 'cup', 'web', 'desk', 'events', 'queues', 'lk2'].map(
      (channel) => ({
        channel,
        complete: true,
        state: 'EXCLUDED',
        nextCursor: null,
        intersections: 0,
        sourceRevision: '1',
      }),
    ),
  };
  const state = {
    data: [entry],
    total: 1,
    valid: true,
    expiresAt: String(grant.expiresAt),
    attest: true,
    override: {} as Record<string, unknown>,
    reply: (): Response => Response.json(state.data),
    binding: structuredClone(binding),
  };
  const current = vi.fn(() =>
    Promise.resolve(
      state.valid
        ? { binding: state.binding, token: 'synthetic', expiresAt: state.expiresAt }
        : null,
    ),
  );
  const metric = vi.fn();
  const transport = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(state.reply()),
  );
  const observe = observeWith(w.tenantId, {
    mode: 'test',
    transport,
    current,
    metric,
    attest: (q) =>
      Promise.resolve(
        state.attest
          ? {
              ...q,
              total: state.total,
              complete: true,
              nextCursor: null,
              bodySha256: createHash('sha256').update(JSON.stringify(state.data)).digest('hex'),
              ...state.override,
            }
          : null,
      ),
  });
  return {
    state,
    metric,
    current,
    transport,
    evidence,
    check: (input: unknown = evidence) => observe(request, grant, binding, input),
  };
}
afterEach(() => vi.useRealTimers());
it('uses a fixed GET for the previous and current Moscow day and an independent count', async () => {
  const f = fixture();
  expect((await f.check()).state).toBe('VERIFIED');
  expect(f.transport).toHaveBeenCalledOnce();
  const [url, init] = f.transport.mock.calls[0]!;
  expect(url instanceof URL ? url.href : null).toBe(
    'https://api.vivacrm.ru/api/v1/breaks?studioId=' +
      binding.studioId +
      '&dateFrom=2099-01-10&dateTo=2099-01-11&includeCanceled=false',
  );
  expect(init).toMatchObject({
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
  });
  expect(init?.body).toBeUndefined();
  expect(f.current).toHaveBeenCalledTimes(2);
  expect(f.metric.mock.calls).toEqual([['VERIFIED']]);
});
it('withholds the GET unless every other channel is current, unique and excluded', async () => {
  const f = fixture(),
    e = f.evidence;
  for (const change of [
    { window: { ...w, courtId: uid() } },
    { includesLunda: false },
    { evidenceId: uid() },
    { observedAt: new Date(Date.now() - 300001).toISOString() },
    { channels: e.channels.slice(1) },
    { channels: [...e.channels.slice(1), e.channels[1]] },
    ...['state', 'complete', 'nextCursor', 'intersections', 'sourceRevision'].map((k) => ({
      channels: [
        ...e.channels.slice(1),
        { ...e.channels[0], [k]: k === 'nextCursor' ? 'more' : null },
      ],
    })),
  ]) {
    expect((await f.check({ ...e, ...change })).state).toBe('UNKNOWN');
  }
  expect(f.transport).not.toHaveBeenCalled();
  f.state.binding.mappingVersion++;
  expect((await f.check()).state).toBe('UNKNOWN');
  expect(f.transport).not.toHaveBeenCalled();
});
it('requires a zoned expiry before transporting a read credential', async () => {
  for (const expiry of ['2099', '2099-01-11T00:00:00', '2000-01-11T00:00:00Z']) {
    const f = fixture();
    f.state.expiresAt = expiry;
    expect((await f.check()).state).toBe('UNKNOWN');
    expect(f.transport).not.toHaveBeenCalled();
  }
});
it('rejects a partial, unauthenticated, stale or substituted response', async () => {
  for (const patch of [
    { complete: false },
    { nextCursor: 'more' },
    { tenantId: uid() },
    { studioId: uid() },
    { dateTo: '2099-01-12' },
    { correlationId: uid() },
    { bodySha256: '0'.repeat(64) },
    { total: 2 },
    { total: 0 },
  ]) {
    const f = fixture();
    f.state.override = patch;
    expect((await f.check()).state).toBe('UNKNOWN');
  }
  for (const reply of [
    () => Response.json([entry], { status: 206 }),
    () => Response.json([entry], { headers: { link: 'more' } }),
    () => new Response('[]'),
    () => Response.json([entry], { headers: { 'content-length': '9999999' } }),
    () => Response.json([entry], { status: 403 }),
  ]) {
    const f = fixture();
    f.state.reply = reply;
    expect((await f.check()).state).toBe('UNKNOWN');
  }
  const raw = fixture();
  raw.state.attest = false;
  expect((await raw.check()).state).toBe('UNKNOWN');
  const f = fixture();
  f.state.reply = () => {
    f.state.valid = false;
    return Response.json([entry]);
  };
  expect((await f.check()).state).toBe('UNKNOWN');
});
it('keeps loss, overlap and technical failures distinct', async () => {
  const f = fixture();
  f.state.data = [];
  f.state.total = 0;
  expect((await f.check()).state).toBe('LOST');
  f.state.data = [entry, { ...entry, id: uid() }];
  f.state.total = 2;
  expect((await f.check()).state).toBe('CONFLICT');
  f.state.reply = () => {
    throw Error('offline');
  };
  for (let i = 0; i < 4; i++) expect((await f.check()).state).toBe('UNKNOWN');
  expect(f.metric).toHaveBeenLastCalledWith('OPEN');
  expect(f.transport).toHaveBeenCalledTimes(5);
});
it('does not send a request after the credential lookup times out', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.current.mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ binding, token: 'synthetic', expiresAt: grant.expiresAt }),
          4000,
        ),
      ),
  );
  const observation = f.check();
  await vi.advanceTimersByTimeAsync(4100);
  expect((await observation).state).toBe('UNKNOWN');
  expect(f.transport).not.toHaveBeenCalled();
});

function intervals() {
  const f = fixture(createIntervalObservation);
  const stamp = (minutes: number) =>
    new Date(Date.parse(w.startsAt) + minutes * 60000).toISOString();
  const block = (a: number, b: number, state = 'blocked') => ({
    startsAt: stamp(a),
    endsAt: stamp(b),
    state,
  });
  const data = f.evidence.channels.map((c) => ({
    channel: c.channel,
    window: { ...w },
    evidenceId: request.evidenceId,
    sourceRevision: c.sourceRevision,
    observedAt: f.evidence.observedAt,
    validUntil: f.evidence.validUntil,
    complete: true,
    nextCursor: null as string | null,
    total: 4,
    includesLunda: c.channel === 'partners',
    includesCompoundBookings: c.channel === 'lk1',
    intervals: [block(45, 90), block(-30, 0, 'reservation'), block(90, 180, 'offer'), block(0, 45)],
  }));
  return { ...f, data, block, stamp };
}
it('covers every minute from unordered spans and keeps adjacent windows independent', async () => {
  const f = intervals();
  const shortest = new Date(Date.now() + 22000).toISOString();
  f.data[3]!.validUntil = shortest;
  const result = await f.check(f.data);
  expect(result.state).toBe('VERIFIED');
  expect(result.validUntil.toISOString()).toBe(shortest);
  expect(f.transport).toHaveBeenCalledOnce();
});
it.each(['offer', 'reservation', 'unknown'])(
  'vetoes %s overlaps even under a complete technical block',
  async (state) => {
    for (let i = 0; i < 8; i++) {
      const f = intervals();
      f.data[i]!.intervals[2] = f.block(89, 180, state);
      expect((await f.check(f.data)).state).toBe('UNKNOWN');
      expect(f.transport).not.toHaveBeenCalled();
    }
  },
);
it('does not bridge a one-second gap or substitute one physical court for another', async () => {
  for (const bad of [
    'gap',
    'court',
    'tenant',
    'version',
    'evidence',
    'end',
    'future',
    'expiry',
    'age',
    'quantity',
    'page',
    'stale',
    'duplicate',
    'anonymous',
    'partner',
    'compound',
    'empty',
    'overflow',
    'summary',
    'missing',
  ]) {
    const f = intervals(),
      row = f.data[0]!;
    switch (bad) {
      case 'gap':
        row.intervals[0]!.startsAt = f.stamp(45).replace(':00.000Z', ':01.000Z');
        break;
      case 'court':
        row.window.courtId = uid();
        break;
      case 'tenant':
        row.window.tenantId = uid();
        break;
      case 'version':
        row.window.mappingVersion++;
        break;
      case 'evidence':
        row.evidenceId = uid();
        break;
      case 'end':
        row.intervals[0]!.endsAt = f.stamp(45);
        break;
      case 'future':
        row.observedAt = new Date(Date.now() + 120000).toISOString();
        break;
      case 'expiry':
        row.validUntil = new Date(Date.now()).toISOString();
        break;
      case 'age':
        row.observedAt = new Date(Date.now() - 300000).toISOString();
        break;
      case 'quantity':
        row.total++;
        break;
      case 'page':
        row.nextCursor = 'more';
        break;
      case 'stale':
        row.complete = false;
        break;
      case 'duplicate':
        f.data[7] = row;
        break;
      case 'anonymous':
        row.sourceRevision = ' ';
        break;
      case 'partner':
        f.data[1]!.includesLunda = false;
        break;
      case 'compound':
        row.includesCompoundBookings = false;
        break;
      case 'empty':
        row.total = 0;
        row.intervals = [];
        break;
      case 'overflow':
        row.total = 4097;
        row.intervals = Array.from({ length: 4097 }, () => f.block(-1, 92));
        break;
      case 'missing':
        f.data.pop();
        break;
    }
    expect((await f.check(bad === 'summary' ? f.evidence : f.data)).state, bad).toBe('UNKNOWN');
    expect(f.transport).not.toHaveBeenCalled();
  }
});
