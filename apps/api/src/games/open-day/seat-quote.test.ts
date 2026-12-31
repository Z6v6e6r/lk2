import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { close, scenario } from '../share-settlement/scenario.test-fixture.js';
import type { OpenOptions } from '../open-seats/contract.js';
import type { Application, Booking } from '../open-seats/store.js';
import { bindAuthenticatedPlayerDay } from './player-session.js';

// D07 ledger and seller proofs are real. SQL transcripts verify the requested
// scope, not PostgreSQL locks, which the separate synthetic stand exercises.
function fixture() {
  const example = scenario();
  const sold = example.sell(1);
  // PostgreSQL returns UTC Date values for the same instants.
  const order = {
    ...sold,
    payment: {
      ...sold.payment,
      startsAt: new Date(sold.payment.startsAt).toISOString(),
      endsAt: new Date(sold.payment.endsAt).toISOString(),
    },
  };
  const { book } = example.tx;
  const { tenantId, stationId, seller, startsAt, endsAt } = book.binding;
  const { gameId, bookingId, organizerId, priceVersion, termsVersion } = book.terms;
  const seat = example.seat(2);
  const actorId = seat.who.actorId;
  const subject = { tenantId, actorId, stationId, tenantKey: 'sandbox' };
  const day = startsAt.slice(0, 10);
  const contactId = uid(),
    quoteId = uid();
  const access = {
    live: true,
    canRead: true,
    admit: true,
    now: example.tx.now,
    afterCommit: () => {},
  };
  const claims = {
    sub: actorId,
    sid: uid(),
    tenants: [tenantId],
    permissions: ['games.play'],
    aud: 'player',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const request = { tenantId, padlHubClaims: claims } as unknown as FastifyRequest;
  const auth = {
    isAccessSessionActive: () => Promise.resolve(access.live),
    getUserContext: () => Promise.resolve({ id: actorId, tenantId, displayName: 'test' }),
  };
  const b: Booking = {
    ...book.binding,
    bookingId,
    organizerId,
    intervalId: uid(),
    state: 'confirmed',
    enabled: true,
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    timeZone: 'Europe/Moscow',
    holdExpiresAt: new Date(access.now - 1),
    quoteId: uid(),
    profile: seller.profile,
    amountMinor: book.terms.courtMinor,
    priceVersion,
    termsVersion,
    protectionRevision: 1,
  };
  const r = {
    gameId,
    revision: 5,
    scheduled: true,
    state: 'recruiting',
    closesAt: new Date(close),
    seatVersions: [1, 2, 1, 1],
  };
  const selection = { seat: 2, expectedVersion: r.revision };
  const application: Application = {
    id: uid(),
    playerId: actorId,
    seat: 2,
    state: 'invited',
    revision: 3,
    expiresAt: new Date(access.now + 30000),
    position: null,
    coveredBy: null,
  };
  const invite = { ...selection, applicationId: application.id };
  const apps: Application[] = [
    { ...application, id: uid(), playerId: organizerId, state: 'paid', seat: 1, expiresAt: null },
  ];
  const fence = {
    revision: 2,
    evidenceId: uid(),
    state: 'VERIFIED',
    verifiedAt: new Date(access.now - 1000),
    validUntil: new Date(access.now + 120000),
  };
  const row: { version: number; quoteId: string; expiresAt: Date } = {
    version: 5,
    quoteId,
    expiresAt: new Date(access.now + 100000),
  };
  const quotes = [row];
  const calls: string[] = [];
  const query = (sql: string, args: unknown[] = []) => {
    calls.push(sql);
    const rows = (...values: unknown[]) =>
      Promise.resolve({ rows: values, rowCount: values.length });
    if (sql === 'commit') access.afterCommit();
    if (sql.includes('from games.sale_bookings b')) {
      expect(args).toEqual([tenantId, stationId, null, gameId]);
      return rows(b);
    }
    if (sql.includes('for update of r,g')) return rows(r);
    if (sql.includes('from games.open_applications where')) return rows(...apps);
    if (sql.includes('from games.open_share_orders'))
      return rows({
        id: order.payment.orderId,
        payerId: organizerId,
        contactId: order.contactId,
        attemptId: order.payment.attemptId,
        amountMinor: order.payment.amountMinor,
        state: order.paymentStatus,
        snapshot: { order, offerId: book.offerId, documents: [] },
      });
    if (sql.includes('from games.sale_protection where')) return rows(fence);
    if (sql.includes('from games.sale_quotes q')) {
      expect(sql).toContain('c.user_id=q.payer_id');
      expect(sql).toContain(
        'q.tenant_id=$1 and q.payer_id=$2 and q.station_id=$3 and q.interval_id=$4',
      );
      expect(sql).toContain('q.protection_revision=$9');
      expect(sql).toContain('limit 2 for share of q,c');
      expect(args).toEqual([
        tenantId,
        actorId,
        stationId,
        b.intervalId,
        seller.profile.sellerProfileId,
        seller.profile.sellerProfileVersion,
        b.amountMinor,
        termsVersion,
        fence.revision,
        args[9],
        new Date(access.now),
        b.serviceId,
        b.serviceVersion,
      ]);
      return args[9] === contactId ? rows(...quotes) : rows();
    }
    return rows({});
  };
  const basisId = uid();
  const benefit = vi.fn(() => ({ state: 'verified' as const, basisId, discountMinor: 123 }));
  const options: OpenOptions = {
    environment: 'local',
    pool: { connect: () => Promise.resolve({ query, release: () => {} }) } as unknown as Pool,
    testNow: () => new Date(access.now),
    port: seat.source.port,
    authorize: (req, scope) =>
      Promise.resolve(req === request && scope === 'user' ? { ...subject } : null),
    canReadCreation: (p) =>
      Promise.resolve(
        access.canRead &&
          p.actorId === actorId &&
          p.tenantId === tenantId &&
          p.stationId === stationId,
      ),
    canReadInvite: () => Promise.resolve(false),
    authorizeWorker: () => Promise.resolve(false),
    admit: () => access.admit,
    sellerName: 'Synthetic',
    benefit,
    verifiedContact: (_db, c) => {
      expect(c).toEqual({ tenantId, payerId: actorId, contactId, version: row.version });
      return Promise.resolve(c);
    },
  };
  const bind = (date = day) =>
    bindAuthenticatedPlayerDay(
      options,
      request,
      auth,
      { JWT_AUDIENCE: 'player', JWT_ADMIN_AUDIENCE: 'admin' },
      date,
    );
  return {
    bind,
    subject,
    calls,
    gameId,
    contactId,
    quoteId,
    row,
    quotes,
    b,
    r,
    apps,
    order,
    fence,
    access,
    options,
    selection,
    invite,
    application,
    benefit,
  };
}

describe('personal open seat offers in an authenticated day', () => {
  it('uses the player quote and own benefit, ignoring the old organizer hold deadline and never writing', async () => {
    const f = fixture(),
      player = await f.bind();
    const read = () => player.seatQuote(f.gameId, f.contactId, f.selection);
    const offer = await read();
    expect(offer).toEqual({
      offerId: f.quoteId,
      quoteId: f.quoteId,
      seats: [2],
      rosterVersion: f.r.revision,
      amountMinor: 2377,
      priceVersion: f.b.priceVersion,
      termsVersion: f.b.termsVersion,
      sellerName: 'Synthetic',
      requiresConversion: false,
      expiresAt: f.row.expiresAt.toISOString(),
    });
    expect(f.benefit).toHaveBeenCalledWith(f.subject, f.quoteId);
    f.fence.validUntil = new Date(f.access.now + 50000);
    expect((await read()).expiresAt).toBe(f.fence.validUntil.toISOString());
    f.options.benefit = () => ({ state: 'none' });
    expect((await read()).amountMinor).toBe(2500);
    expect(f.calls.join(' ')).not.toMatch(
      /insert into|update games|delete from|open_creation_intents|open_invite_intents/i,
    );
  });
  it('restricts invitation pricing to its live owner, exact seat, application and roster even with a waiting queue', async () => {
    const f = fixture(),
      player = await f.bind();
    f.apps.push(f.application, {
      ...f.application,
      id: uid(),
      playerId: uid(),
      seat: null,
      expiresAt: null,
      state: 'queued',
      position: 1,
    });
    const read = (input: unknown) => player.seatQuote(f.gameId, f.contactId, input);
    expect((await read(f.invite)).expiresAt).toBe(f.application.expiresAt!.toISOString());
    for (const bad of [
      f.selection,
      { ...f.invite, applicationId: uid() },
      { ...f.invite, seat: 3 },
      { ...f.invite, expectedVersion: 4 },
    ])
      await expect(read(bad)).rejects.toThrow();
    f.application.playerId = uid();
    await expect(read(f.invite)).rejects.toThrow('FORBIDDEN');
    f.application.playerId = f.subject.actorId;
    f.access.now = f.application.expiresAt!.getTime();
    await expect(read(f.invite)).rejects.toThrow('FORBIDDEN');
    f.application.state = 'expired';
    await expect(read(f.invite)).rejects.toThrow('FORBIDDEN');
    expect(f.benefit).toHaveBeenCalledTimes(1);
  });
  it('rejects a response expiring while session checks complete', async () => {
    const f = fixture(),
      player = await f.bind();
    f.apps.push(f.application);
    f.access.afterCommit = () => {
      f.access.now = f.application.expiresAt!.getTime();
    };
    await expect(player.seatQuote(f.gameId, f.contactId, f.invite)).rejects.toThrow(
      'SALE_QUOTE_EXPIRED',
    );
  });
  it('refuses occupied, queued or stale seats and caller supplied identities, prices or quote IDs', async () => {
    const f = fixture(),
      player = await f.bind();
    const read = (input: unknown) => player.seatQuote(f.gameId, f.contactId, input);
    for (const bad of [
      { actorId: uid() },
      { amountMinor: 1 },
      { quoteId: uid() },
      { seat: 0 },
      { seat: 1 },
      { expectedVersion: 3 },
    ])
      await expect(read({ ...f.selection, ...bad })).rejects.toThrow();
    f.apps.push({
      ...f.application,
      id: uid(),
      playerId: uid(),
      seat: null,
      expiresAt: null,
      state: 'queued',
      position: 1,
    });
    await expect(read(f.selection)).rejects.toThrow('FORBIDDEN');
    f.apps.pop();
    f.apps.push({ ...f.application, state: 'pending', seat: 3, expiresAt: null });
    await expect(read(f.selection)).rejects.toThrow('FORBIDDEN');
    expect(f.benefit).not.toHaveBeenCalled();
  });
  it('never falls back to organizer, another recipient or an ambiguous or expired price', async () => {
    const f = fixture(),
      player = await f.bind();
    const read = () => player.seatQuote(f.gameId, f.contactId, f.selection);
    await expect(player.seatQuote(f.gameId, uid(), f.selection)).rejects.toThrow(
      'SALE_QUOTE_EXPIRED',
    );
    f.quotes.push({ ...f.row, quoteId: uid() });
    await expect(read()).rejects.toThrow('SALE_QUOTE_EXPIRED');
    f.quotes.pop();
    f.row.quoteId = f.b.quoteId;
    await expect(read()).rejects.toThrow('SALE_QUOTE_EXPIRED');
    f.row.quoteId = f.quoteId;
    f.row.expiresAt = new Date(f.access.now);
    await expect(read()).rejects.toThrow('SALE_QUOTE_EXPIRED');
    f.quotes.pop();
    await expect(read()).rejects.toThrow('SALE_QUOTE_EXPIRED');
    expect(f.benefit).not.toHaveBeenCalled();
  });
  it('refuses a different Moscow day or missing player grant without consulting the personal price', async () => {
    const f = fixture(),
      other = await f.bind('2030-01-17');
    await expect(other.seatQuote(f.gameId, f.contactId, f.selection)).rejects.toThrow('FORBIDDEN');
    f.access.canRead = false;
    await expect(f.bind()).rejects.toThrow('FORBIDDEN');
    Object.assign(f.options, { canReadCreation: undefined });
    await expect(f.bind()).rejects.toThrow('FORBIDDEN');
    expect(f.benefit).not.toHaveBeenCalled();
  });
  type F = ReturnType<typeof fixture>;
  const failures: [string, (f: F) => void, string][] = [
    [
      'lost grant',
      (f) => {
        f.access.canRead = false;
      },
      'FORBIDDEN',
    ],
    [
      'other station',
      (f) => {
        f.subject.stationId = uid();
      },
      'FORBIDDEN',
    ],
    [
      'organizer',
      (f) => {
        f.b.organizerId = f.subject.actorId;
      },
      'FORBIDDEN',
    ],
    [
      'unpaid booking',
      (f) => {
        f.b.state = 'held';
      },
      'FORBIDDEN',
    ],
    [
      'disabled interval',
      (f) => {
        f.b.enabled = false;
      },
      'SALE_PROTECTION_UNVERIFIED',
    ],
    [
      'not scheduled',
      (f) => {
        f.r.scheduled = false;
      },
      'FORBIDDEN',
    ],
    [
      'draft',
      (f) => {
        f.r.state = 'draft';
      },
      'FORBIDDEN',
    ],
    [
      'declined organizer',
      (f) => {
        f.order.paymentStatus = 'declined';
      },
      'SALE_VERSION_CONFLICT',
    ],
    [
      'recruitment deadline',
      (f) => {
        f.access.now = close;
      },
      'SALE_QUOTE_EXPIRED',
    ],
    [
      'lost protection',
      (f) => {
        f.fence.state = 'LOST';
      },
      'SALE_PROTECTION_UNVERIFIED',
    ],
    [
      'previous revision',
      (f) => {
        f.fence.revision = 0;
      },
      'SALE_PROTECTION_UNVERIFIED',
    ],
    [
      'expired protection',
      (f) => {
        f.fence.validUntil = new Date(f.access.now);
      },
      'SALE_PROTECTION_UNVERIFIED',
    ],
    [
      'sales stopped',
      (f) => {
        f.access.admit = false;
      },
      'SALE_PROTECTION_UNVERIFIED',
    ],
    [
      'changed seller',
      (f) => {
        f.b.profile = { ...f.order.payment.seller.profile, sellerId: uid() };
      },
      'SALE_PROFILE_INACTIVE',
    ],
    [
      'changed merchant',
      (f) => {
        f.options.port.route.acquiring.merchantId = uid();
      },
      'SALE_PROFILE_INACTIVE',
    ],
    [
      'unverified contact',
      (f) => {
        f.options.verifiedContact = (_db, c) => Promise.resolve({ ...c, version: c.version + 1 });
      },
      'FORBIDDEN',
    ],
    [
      'invalid benefit',
      (f) => {
        f.options.benefit = () => ({ state: 'verified', basisId: uid(), discountMinor: 2500 });
      },
      'FORBIDDEN',
    ],
    [
      'revocation during read',
      (f) => {
        f.access.afterCommit = () => {
          f.access.live = false;
        };
      },
      'AUTH_REQUIRED',
    ],
  ];
  it.each(failures)('denies a quote on %s', async (_label, change, reason) => {
    const f = fixture(),
      player = await f.bind();
    change(f);
    await expect(player.seatQuote(f.gameId, f.contactId, f.selection)).rejects.toThrow(reason);
  });
});
