import { createHash, randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { scenario } from '../share-settlement/scenario.test-fixture.js';
import type { OpenOptions } from '../open-seats/contract.js';
import { bindCreationJournal, bindInviteJournal } from './journal.js';
import type { OpenDaySession } from './directory.js';

// Transcripts check dispatch order and scope. The stand separately exercises
// PostgreSQL row locks, unique constraints and RLS under a non-owner role.
function fixture(staff = false) {
  const example = scenario();
  const { tenantId, stationId } = example.tx.book.binding;
  const actorId = example.organizer.actorId,
    gameId = uid(),
    day = '2027-01-11';
  const subject = { tenantId, actorId, stationId, tenantKey: 'sandbox' };
  const grant = {
    ...subject,
    grantId: uid(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    permission: staff ? ('game_sales.roster.read' as const) : ('games.play' as const),
  };
  const request = {} as FastifyRequest;
  const session: OpenDaySession = () => Promise.resolve({ ...grant });
  const body = {
    holdId: uid(),
    quoteId: uid(),
    receiptContactId: uid(),
    acceptedAmountMinor: 200000,
    termsVersion: 1,
  };
  const draft = uid(),
    key = uid();
  const start = Date.parse(day + 'T14:00:00+03:00');
  const booking = {
    serviceId: example.tx.book.binding.serviceId,
    serviceVersion: example.tx.book.binding.serviceVersion,
    profile: {
      ...example.tx.book.binding.seller.profile,
      validFrom: new Date(start - 86400000).toISOString(),
      validUntil: new Date(start + 86400000).toISOString(),
    },
    bookingId: uid(),
    intervalId: uid(),
    amountMinor: 800000,
    protectionRevision: 1,
    priceVersion: 1,
    state: staff ? 'confirmed' : 'held',
    organizerId: actorId,
    enabled: true,
    quoteId: body.quoteId,
    termsVersion: 1,
    startsAt: new Date(start),
    timeZone: 'Europe/Moscow',
    holdExpiresAt: new Date(start - 3600000),
  };
  const roster = {
    gameId,
    state: 'recruiting',
    revision: 7,
    scheduled: true,
    closesAt: new Date(start - 7200000),
  };
  const now = start - 14400000;
  const inviteVerifiedAt = now - 1000;
  const state = {
    now,
    inviteProtectionUntil: inviteVerifiedAt + 300_000,
    read: true,
    write: true,
    contact: true,
    quoteUntil: start - 7200000,
    validUntil: start - 7200000,
    prior: false,
    size: 0,
    failCommit: false,
    locked: false,
    occupied: false,
  };
  const target = { tenantId, stationId, day, actorId, gameId };
  const offer = { expectedVersion: 7, seat: 2 as const, applicationId: uid() };
  const ref = {
    ...target,
    key,
    issuedAt: new Date(state.now).toISOString(),
    expiresAt: new Date(state.now + 300000).toISOString(),
    fingerprint: createHash('sha256')
      .update(JSON.stringify(['game_sales.roster.invite', target, offer]))
      .digest('hex'),
  };
  const receipts: { invitation: typeof offer; revision: number }[] = [];
  const creates: { draftId: unknown; operationKey: unknown; body: unknown }[] = [];
  const invites: {
    key: string;
    version: number;
    fingerprint: string;
    issuedAt: Date;
    expiresAt: Date;
  }[] = [];
  const calls: string[] = [];
  const access = { afterWrite: () => {}, afterCommit: () => {} };
  const query = (sql: string, args: unknown[] = []) => {
    calls.push(sql);
    const rows = (...values: unknown[]) =>
      Promise.resolve({ rows: values, rowCount: values.length });
    if (sql === 'commit') {
      if (state.failCommit) throw Error('uncertain commit');
      access.afterCommit();
      return rows();
    }
    if (sql.includes("set_config('app.open_station_id'")) expect(args).toEqual([stationId, day]);
    if (sql.includes('from games.sale_bookings b')) return rows(booking);
    if (sql.includes('from games.sale_commands c') && sql.includes('payload_digest digest'))
      return state.prior ? rows({}) : rows();
    if (sql.includes('from games.sale_quotes q')) {
      expect(args).toEqual([
        tenantId,
        body.quoteId,
        actorId,
        body.receiptContactId,
        stationId,
        booking.intervalId,
        booking.amountMinor,
        1,
        1,
        1,
      ]);
      expect(sql).toContain('newer.revision>p.revision');
      return state.contact
        ? rows({
            version: 1,
            expiresAt: new Date(state.quoteUntil),
            from: new Date(state.now - 1000),
            until: new Date(state.validUntil),
          })
        : rows();
    }
    if (sql.includes('count(*)::int n')) return rows({ n: state.size });
    if (sql.includes('from games.open_creation_intents')) return rows(...creates);
    if (sql.includes('insert into games.open_creation_intents')) {
      expect(args.slice(0, 4)).toEqual([tenantId, actorId, stationId, day]);
      expect(args.slice(6)).toEqual([
        body.holdId,
        body.quoteId,
        body.receiptContactId,
        body.termsVersion,
        body.acceptedAmountMinor,
      ]);
      expect(sql).toContain('on conflict do nothing');
      if (creates.length) return rows();
      creates.push({ draftId: args[5], operationKey: args[4], body });
      access.afterWrite();
      return rows({});
    }
    if (sql.includes('from games.sale_protection where'))
      return rows({
        revision: 1,
        state: 'VERIFIED',
        verifiedAt: new Date(inviteVerifiedAt),
        validUntil: new Date(state.inviteProtectionUntil),
      });
    if (sql.includes('from games.open_invite_intents')) {
      expect(args).toEqual([tenantId, actorId, stationId, day, gameId]);
      return rows(...invites);
    }
    if (sql.includes('from games.open_command_results')) return rows(...receipts);
    if (sql.includes('for update of r,g')) return rows(roster);
    if (sql.includes('from games.open_applications where'))
      return rows(
        { id: offer.applicationId, state: 'queued', position: 1 },
        ...(state.occupied ? [{ state: 'paid', seat: 2 }] : []),
      );
    if (sql.includes('from games.open_share_orders')) return rows();
    if (sql.includes('select 1 from games.sale_commands where'))
      return state.prior ? rows({}) : rows();
    if (sql.includes('insert into games.open_invite_intents')) {
      expect(args).toEqual([
        tenantId,
        actorId,
        stationId,
        day,
        gameId,
        key,
        7,
        ref.fingerprint,
        ref.issuedAt,
        ref.expiresAt,
      ]);
      expect(sql).toContain('on conflict do nothing');
      if (state.locked) return rows();
      invites.push({
        key,
        version: 7,
        fingerprint: ref.fingerprint,
        issuedAt: new Date(ref.issuedAt),
        expiresAt: new Date(ref.expiresAt),
      });
      access.afterWrite();
      return rows({});
    }
    return rows({});
  };
  const options: OpenOptions = {
    environment: 'local',
    pool: { connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool,
    testNow: () => new Date(state.now),
    port: example.seat(1).source.port,
    authorize: (req, scope) =>
      Promise.resolve(
        req === request && (scope !== 'game_sales.roster.invite' || state.write)
          ? { ...subject }
          : null,
      ),
    authorizeWorker: () => Promise.resolve(false),
    canReadCreation: () => Promise.resolve(state.read),
    canReadInvite: () => Promise.resolve(state.read),
    verifiedContact: (_db, c) => Promise.resolve(c),
    sellerName: 'Synthetic',
    admit: () => true,
    benefit: () => ({ state: 'none' }),
  };
  const creation = () => bindCreationJournal(options, request, day, session);
  const invitation = () => bindInviteJournal(options, request, session);
  const scope = () => ({ ...subject, grantId: grant.grantId, day });
  const send = vi.fn(() => Promise.resolve('sent'));
  return {
    creation,
    invitation,
    scope,
    state,
    calls,
    grant,
    key,
    draft,
    body,
    booking,
    roster,
    ref,
    target,
    receipts,
    offer,
    access,
    creates,
    invites,
    send,
    options,
  };
}

describe('D10 durable creation intent', () => {
  it('commits once before dispatch, rebinds only the same authenticated owner, and never retries after a lost reply', async () => {
    const f = fixture(),
      host = await f.creation();
    const before = f.scope();
    const lost = vi.fn((body: unknown, key: string) => {
      expect(f.calls.at(-1)).toBe('commit');
      expect(body).toEqual(f.body);
      expect(key).toBe(f.key);
      return Promise.reject(Error('reply lost'));
    });
    await expect(host.create(f.draft, f.body, f.key, lost)).rejects.toThrow('reply lost');
    f.grant.grantId = uid();
    await expect(host.journal(before)).rejects.toThrow('FORBIDDEN');
    const fresh = await f.creation();
    await expect(fresh.journal(before)).rejects.toThrow('FORBIDDEN');
    await expect(fresh.journal(f.scope())).resolves.toEqual({
      ...f.scope(),
      complete: true,
      entries: [{ draftId: f.draft, operationKey: f.key, body: f.body }],
    });
    await expect(fresh.create(f.draft, f.body, f.key, lost)).rejects.toThrow();
    await expect(fresh.create(uid(), f.body, uid(), lost)).rejects.toThrow();
    expect(lost).toHaveBeenCalledTimes(1);
  });
  it('allows only one dispatch for a duplicate submitted by two bindings', async () => {
    const f = fixture();
    const a = await f.creation(),
      b = await f.creation();
    const results = await Promise.allSettled([
      a.create(f.draft, f.body, f.key, f.send),
      b.create(f.draft, f.body, f.key, f.send),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('does not send on drift, missing ownership, an uncertain commit or a revoked session', async () => {
    for (const mutate of [
      (f: ReturnType<typeof fixture>) => {
        f.booking.organizerId = uid();
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.contact = false;
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.size = 100;
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.prior = true;
      },
      (f: ReturnType<typeof fixture>) => {
        f.booking.startsAt = new Date('2027-01-11T21:00:00Z');
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.now = f.booking.holdExpiresAt.getTime();
      },
      (f: ReturnType<typeof fixture>) => {
        f.grant.expiresAt = new Date(0).toISOString();
      },
      (f: ReturnType<typeof fixture>) => {
        f.state.failCommit = true;
      },
      (f: ReturnType<typeof fixture>) => {
        f.access.afterWrite = () => {
          f.state.read = false;
        };
      },
      (f: ReturnType<typeof fixture>) => {
        f.access.afterCommit = () => {
          f.grant.grantId = uid();
        };
      },
    ]) {
      const f = fixture();
      const host = await f.creation();
      mutate(f);
      await expect(host.create(f.draft, f.body, f.key, f.send)).rejects.toThrow();
      expect(f.send).not.toHaveBeenCalled();
    }
  });
  it('leaves the hold and key reusable after a rejected amount, stale evidence or wrong contact', async () => {
    const f = fixture(),
      host = await f.creation();
    const send = (amount: number) =>
      host.create(f.draft, { ...f.body, acceptedAmountMinor: amount }, f.key, f.send);
    const verify = f.options.verifiedContact;
    f.options.verifiedContact = (_db, c) => Promise.resolve({ ...c, version: c.version + 1 });
    await expect(send(200000)).rejects.toThrow('FORBIDDEN');
    f.options.verifiedContact = verify;
    const valid = f.state.quoteUntil;
    f.state.quoteUntil = f.state.now;
    await expect(send(200000)).rejects.toThrow('SALE_QUOTE_EXPIRED');
    f.state.quoteUntil = valid;
    f.state.validUntil = f.state.now;
    await expect(send(200000)).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    f.state.validUntil = valid;
    await expect(send(200001)).rejects.toThrow('SALE_VERSION_CONFLICT');
    const basisId = uid();
    f.options.benefit = () => ({ state: 'verified', discountMinor: 500, basisId });
    await expect(send(200000)).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(f.creates).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
    f.body.acceptedAmountMinor = 199500;
    await expect(send(199500)).resolves.toBe('sent');
    expect(f.creates).toHaveLength(1);
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('quotes only the current owner without dispatch and rechecks the price at creation', async () => {
    const f = fixture(),
      host = await f.creation(),
      { holdId, receiptContactId, quoteId } = f.body;
    const get = () => host.quote(holdId, receiptContactId);
    f.state.validUntil = f.state.now + 15000;
    const basisId = uid();
    f.options.benefit = () => ({ state: 'verified', discountMinor: 500, basisId });
    expect(await get()).toEqual({
      holdId,
      offerId: quoteId,
      quoteId,
      termsVersion: 1,
      rosterVersion: 1,
      priceVersion: 1,
      amountMinor: 199500,
      sellerName: 'Synthetic',
      requiresConversion: false,
      expiresAt: new Date(f.state.validUntil).toISOString(),
      seats: [1],
    });
    await expect(host.create(f.draft, f.body, f.key, f.send)).rejects.toThrow();
    f.state.contact = false;
    await expect(get()).rejects.toThrow();
    f.state.contact = true;
    f.booking.profile.validUntil = new Date(f.state.now).toISOString();
    await expect(get()).rejects.toThrow();
    f.booking.profile.validUntil = new Date(f.state.validUntil).toISOString();
    f.booking.profile.sellerId = uid();
    await expect(get()).rejects.toThrow();
    f.booking.organizerId = uid();
    await expect(get()).rejects.toThrow();
    expect(f.creates).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('rejects unknown fields before storing and denies non-test composition', async () => {
    const f = fixture();
    const host = await f.creation();
    await expect(host.create(f.draft, { ...f.body, extra: 1 }, f.key, f.send)).rejects.toThrow();
    expect(f.calls).toEqual([]);
    f.options.environment = 'production' as 'ci';
    await expect(f.creation()).rejects.toThrow('TEST_ONLY');
    await expect(f.invitation()).rejects.toThrow('TEST_ONLY');
  });
});

describe('D10 server-only shift invitation journal', () => {
  it('preserves the original reference across duplicates and a verified grant rotation', async () => {
    const f = fixture(true);
    const owner = await f.invitation();
    expect(await owner.recentInvite(f.target)).toBeNull();
    expect(await owner.reserveInvite(f.ref)).toBe('inserted');
    const next = { ...f.ref, issuedAt: new Date(++f.state.now).toISOString() };
    expect(await owner.reserveInvite(next)).toBe('existing');
    f.grant.grantId = uid();
    await expect(owner.recentInvite(f.target)).rejects.toThrow('FORBIDDEN');
    const fresh = await f.invitation();
    expect(await fresh.recentInvite(f.target)).toEqual(f.ref);
    await expect(fresh.reserveInvite({ ...f.ref, fingerprint: '0'.repeat(64) })).rejects.toThrow();
    expect(f.invites).toHaveLength(1);
    f.state.write = false;
    await expect(fresh.recentInvite(f.target)).rejects.toThrow('FORBIDDEN');
  });
  it('requires the exact receipt after expiry and never rotates an unresolved key', async () => {
    const f = fixture(true);
    const owner = await f.invitation();
    await owner.reserveInvite(f.ref);
    const another = () =>
      owner.reserveInvite({
        ...f.ref,
        key: uid(),
        issuedAt: new Date(f.state.now).toISOString(),
        expiresAt: new Date(f.state.now + 60000).toISOString(),
      });
    await expect(another()).rejects.toThrow();
    f.state.now = Date.parse(f.ref.expiresAt);
    await expect(owner.recentInvite(f.target)).rejects.toThrow();
    await expect(another()).rejects.toThrow();
    f.receipts.push({ revision: 8, invitation: { ...f.offer, applicationId: uid() } });
    await expect(owner.recentInvite(f.target)).rejects.toThrow();
    f.receipts[0]!.invitation = f.offer;
    expect(await owner.recentInvite(f.target)).toBeNull();
    expect(f.invites).toHaveLength(1);
  });
  it('denies scope drift, stale times, a non-head applicant, a taken seat, and lost grants', async () => {
    const f = fixture(true);
    const owner = await f.invitation();
    for (const ref of [
      { ...f.ref, day: '2027-01-12' },
      { ...f.ref, actorId: uid() },
      { ...f.ref, tenantId: uid() },
      { ...f.ref, stationId: uid() },
      { ...f.ref, expiresAt: f.ref.issuedAt },
      { ...f.ref, issuedAt: new Date(f.state.now + 1).toISOString() },
      { ...f.ref, expiresAt: new Date(f.state.now + 300001).toISOString() },
      { ...f.ref, fingerprint: '1'.repeat(64) },
      { ...f.ref, extra: 1 },
    ])
      await expect(owner.reserveInvite(ref)).rejects.toThrow();
    const until = f.state.inviteProtectionUntil;
    f.state.inviteProtectionUntil = f.state.now;
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    f.state.inviteProtectionUntil = until + 1;
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    expect(f.invites).toHaveLength(0);
    f.state.inviteProtectionUntil = until;
    f.state.occupied = true;
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow();
    f.state.occupied = false;
    f.state.prior = true;
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow();
    f.state.prior = false;
    f.state.locked = true;
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow();
    expect(f.invites).toHaveLength(0);
    f.state.locked = false;
    f.access.afterWrite = () => {
      f.state.write = false;
    };
    await expect(owner.reserveInvite(f.ref)).rejects.toThrow('FORBIDDEN');
    expect(f.calls.at(-1)).toBe('rollback');
  });
});
