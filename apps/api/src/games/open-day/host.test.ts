import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { command } from '../local-orders/order.js';
import { mutations, type OpenOptions, type Principal } from '../open-seats/contract.js';
import { scenario } from '../share-settlement/scenario.test-fixture.js';
import { bindPlayerDay, bindShiftDay, type CreationJournal } from './host.js';

const day = '2027-01-11';
function setup() {
  const s = scenario();
  const { tenantId, stationId } = s.tx.book.binding;
  const actorId = s.organizer.actorId;
  const principal = { tenantId, actorId, stationId, tenantKey: 'sandbox' };
  const grant = {
    ...principal,
    permission: 'games.play' as const,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    grantId: uid(),
  };
  const request = {} as FastifyRequest;
  const authorize = vi.fn<OpenOptions['authorize']>((req) =>
    Promise.resolve(req === request ? { ...principal } : null),
  );
  const current = vi.fn((req: FastifyRequest) => Promise.resolve(req === request ? grant : null));
  const read = vi.fn((p: Principal) =>
    Promise.resolve(p.actorId === actorId && p.tenantId === tenantId && p.stationId === stationId),
  );
  const gameId = uid();
  const row = {
    gameId,
    courtId: uid(),
    startsAt: new Date(day + 'T11:00:00+03:00'),
    rosterVersion: 1,
  };
  const pointer = { draftId: uid(), operationKey: uid() };
  const body = {
    quoteId: uid(),
    holdId: uid(),
    receiptContactId: uid(),
    termsVersion: 1,
    acceptedAmountMinor: 123456,
  };
  const entry = { ...pointer, body };
  const scope = { ...principal, grantId: grant.grantId, day };
  const snapshot = { ...scope, complete: true, entries: [entry] };
  const journal = vi.fn<CreationJournal>(() => Promise.resolve(snapshot));
  const input = mutations.parse({ op: 'create', body });
  const cmd = command('open.create', pointer.operationKey, [JSON.stringify(input)]);
  const data = {
    commands: [
      { stationId, digest: cmd.payloadDigest, response: { gameId, privateField: 'not exported' } },
    ],
    games: [row],
  };
  const query = vi.fn((sql: string, params?: unknown[]) => {
    expect(sql).not.toMatch(/\b(insert|update|delete)\b/i);
    if (sql.includes('from games.sale_commands')) {
      expect(params).toEqual([tenantId, actorId, 'open.create', cmd.keyDigest]);
      return Promise.resolve({ rows: data.commands });
    }
    if (sql.includes('from games.open_rosters')) return Promise.resolve({ rows: data.games });
    return Promise.resolve({ rows: [{ ok: 1 }] });
  });
  const connect = vi.fn(() => Promise.resolve({ query, release: vi.fn() }));
  const options: OpenOptions = {
    environment: 'local',
    pool: { connect } as unknown as Pool,
    port: s.seat(1).source.port,
    authorize,
    canReadCreation: read,
    authorizeWorker: () => Promise.resolve(false),
    canReadInvite: () => Promise.resolve(false),
    verifiedContact: () => Promise.resolve(null),
    sellerName: 'Тестовая станция',
    admit: () => false,
    benefit: () => ({ state: 'none' }),
  };
  const bind = () => bindPlayerDay(options, request, day, current, journal);
  const lookup = async () => (await bind()).lookupCreation(pointer.draftId, pointer.operationKey);
  return {
    options,
    request,
    principal,
    authorize,
    grant,
    current,
    read,
    journal,
    scope,
    snapshot,
    entry,
    pointer,
    body,
    gameId,
    data,
    connect,
    bind,
    lookup,
  };
}

describe('D10 request-bound directories and original command recovery', () => {
  it('passes the server request to both guards, reveals only references and looks up the original after a reload', async () => {
    const a = setup();
    const view = await (await a.bind()).directory();
    expect(a.authorize).toHaveBeenCalledWith(a.request, 'user');
    expect(a.current).toHaveBeenCalledWith(a.request);
    expect(a.journal).toHaveBeenCalledWith(a.scope);
    expect(view.pendingCreations).toEqual([a.pointer]);
    expect(view.games).toEqual([{ gameId: a.gameId, rosterVersion: 1 }]);
    expect(JSON.stringify(view)).not.toContain(a.body.receiptContactId);
    expect(await a.lookup()).toEqual({ gameId: a.gameId });
  });
  it('binds a shift without any recovery, payment or invitation capability', async () => {
    const a = setup();
    const staff = () =>
      Promise.resolve({ ...a.grant, permission: 'game_sales.roster.read' as const });
    const owner = await bindShiftDay(a.options, a.request, staff);
    expect(Object.keys(owner)).toEqual(['list']);
    expect((await owner.list(day)).items).toEqual([
      { ...a.data.games[0], startsAt: a.data.games[0]?.startsAt.toISOString() },
    ]);
    expect(a.authorize).toHaveBeenCalledWith(a.request, 'game_sales.roster.read');
    expect(a.read).not.toHaveBeenCalled();
    await expect(bindShiftDay(a.options, a.request, a.current)).rejects.toThrow();
    a.authorize.mockResolvedValue(null);
    await expect(owner.list(day)).rejects.toThrow();
  });
  it.each(['tenantId', 'actorId', 'stationId', 'tenantKey'] as const)(
    'rejects D07 mismatch of %s before touching data',
    async (field) => {
      const a = setup();
      a.authorize.mockResolvedValue({ ...a.principal, [field]: uid() });
      await expect(a.bind()).rejects.toThrow();
      expect(a.journal).not.toHaveBeenCalled();
      expect(a.connect).not.toHaveBeenCalled();
    },
  );
  it('checks expiry, replacement of a valid grant and the mode on each call', async () => {
    const a = setup();
    const host = await a.bind();
    const initial = { ...a.grant };
    a.grant.expiresAt = new Date(0).toISOString();
    await expect(host.directory()).rejects.toThrow();
    Object.assign(a.grant, initial, { grantId: uid() });
    await expect(host.directory()).rejects.toThrow();
    Object.assign(a.grant, initial);
    a.options.environment = 'production' as 'local';
    await expect(host.directory()).rejects.toThrow();
    expect(a.connect).not.toHaveBeenCalled();
  });
  it('does not disclose journal pointers without independent permission or after revocation', async () => {
    const a = setup();
    const host = await a.bind();
    a.read.mockResolvedValue(false);
    await expect(host.directory()).rejects.toThrow();
    expect(a.journal).not.toHaveBeenCalled();
    a.read.mockResolvedValue(true);
    a.journal.mockImplementation(() => {
      a.authorize.mockResolvedValue(null);
      return Promise.resolve(a.snapshot);
    });
    await expect(host.directory()).rejects.toThrow();
  });
  it('rejects another grant, scope drift, extra fields, duplicate pointers and an incomplete journal', async () => {
    const a = setup();
    const host = await a.bind();
    for (const delta of [
      { grantId: uid() },
      { actorId: uid() },
      { stationId: uid() },
      { tenantId: uid() },
      { tenantKey: 'other' },
      { day: '2027-01-12' },
      { complete: false },
      { unknown: true },
      { entries: [a.entry, { ...a.entry, draftId: uid() }] },
      { entries: [a.entry, { ...a.entry, operationKey: uid() }] },
      { entries: [{ ...a.entry, body: { ...a.body, extra: 1 } }] },
      { entries: Array(101).fill(a.entry) },
    ]) {
      a.journal.mockResolvedValue({ ...a.snapshot, ...delta });
      await expect(host.directory()).rejects.toThrow();
    }
  });
  it('never retries or resolves another draft when the marker or receipt is absent', async () => {
    const a = setup(),
      host = await a.bind();
    expect(await host.lookupCreation(uid(), a.pointer.operationKey)).toBeNull();
    expect(await host.lookupCreation(a.pointer.draftId, uid())).toBeNull();
    expect(a.connect).not.toHaveBeenCalled();
    a.data.commands = [];
    expect(await a.lookup()).toBeNull();
    expect((await host.directory()).pendingCreations).toEqual([a.pointer]);
  });
  it('refuses another receipt recipient, a changed original or a game outside the directory', async () => {
    const a = setup();
    a.journal.mockResolvedValueOnce({
      ...a.snapshot,
      entries: [{ ...a.entry, body: { ...a.body, receiptContactId: uid() } }],
    });
    await expect(a.lookup()).rejects.toThrow();
    a.journal
      .mockResolvedValueOnce(a.snapshot)
      .mockResolvedValueOnce({ ...a.snapshot, entries: [] });
    await expect(a.lookup()).rejects.toThrow();
    a.data.games = [];
    await expect(a.lookup()).rejects.toThrow();
  });
  it('rejects a revoked recovery grant during the final journal read', async () => {
    const a = setup();
    a.journal.mockResolvedValueOnce(a.snapshot).mockImplementationOnce(() => {
      a.read.mockResolvedValue(false);
      return Promise.resolve(a.snapshot);
    });
    await expect(a.lookup()).rejects.toThrow();
  });
});
