import { randomUUID as uid } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { command } from '../local-orders/order.js';
import { close, scenario } from '../share-settlement/scenario.test-fixture.js';
import type { OpenOptions } from '../open-seats/contract.js';
import type { Application, Booking } from '../open-seats/store.js';
import { bindAuthenticatedPlayerDay } from './player-session.js';

// D07 ledger and seller proofs are real. SQL transcripts verify the requested
// scope, not PostgreSQL locks, which the separate synthetic stand exercises.
function fixture(journalQuery?: (sql: string, args: unknown[]) => unknown[] | undefined) {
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
    const records = journalQuery?.(sql, args);
    if (records) return rows(...records);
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
    day,
    sessionId: claims.sid,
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

// Use the same authenticated host, grant and quote fixture for the journal.
// Only SQL persistence is simulated. The PostgreSQL stand covers RLS and locks.
async function journalFixture(invited = false) {
  const store = {
    inserts: [] as unknown[][],
    intents: [] as unknown[],
    receipts: [] as unknown[],
    orders: [] as unknown[],
    prior: [] as unknown[],
    collision: false,
  };
  const f: ReturnType<typeof fixture> = fixture((sql, args) => {
    const { gameId, b, day, r } = f;
    const { tenantId, actorId, stationId } = f.subject;
    const owner = [tenantId, actorId, stationId, day, gameId];
    if (sql.includes('order by g.starts_at'))
      return [{ gameId, courtId: b.courtId, startsAt: b.startsAt, rosterVersion: r.revision }];
    if (sql.includes('from games.open_creation_intents')) return [];
    if (sql.includes('select c.payload_digest digest')) return store.prior;
    if (sql.includes('from games.open_seat_intents')) {
      expect(args).toEqual(owner);
      return store.intents;
    }
    if (sql.includes('insert into games.open_seat_intents')) {
      expect(sql).toContain('on conflict do nothing');
      expect(args.slice(0, 5)).toEqual(owner);
      if (store.collision) return [];
      store.inserts.push(args);
      const [
        operationKey,
        intent,
        expectedVersion,
        seat,
        interval,
        quoteId,
        receiptContactId,
        termsVersion,
        priceVersion,
        amountMinor,
        applicationId,
        applicationVersion,
      ] = args.slice(5);
      expect(interval).toBe(b.intervalId);
      store.intents.push({
        original: {
          operationKey,
          intent,
          expectedVersion,
          seat,
          quoteId,
          receiptContactId,
          termsVersion,
          priceVersion,
          amountMinor,
          ...(applicationId ? { applicationId, applicationVersion } : {}),
        },
      });
      return [{}];
    }
    if (sql.includes('from games.open_command_results')) {
      expect(sql).toContain('c.key_digest=$7 and c.payload_digest=$8 and c.aggregate_id=r.game_id');
      expect(sql).toContain("o.kind='seat' and o.seat=i.seat and o.offer_id=i.quote_id");
      expect(sql).toContain('o.payer_id=i.actor_id');
      expect(sql).toContain('c.aggregate_version=i.roster_version+1');
      expect(args).toEqual([
        tenantId,
        actorId,
        stationId,
        gameId,
        key,
        proof.operation,
        proof.keyDigest,
        proof.payloadDigest,
      ]);
      return store.receipts;
    }
    if (sql.includes('from games.open_share_orders') && store.orders.length) return store.orders;
  });
  const player = await f.bind();
  const { access } = await player.directory();
  const { gameId, contactId: receiptContactId, quoteId, application, b } = f;
  const { stationId, actorId } = f.subject;
  const { termsVersion, priceVersion } = b;
  const scope = { access, gameId, stationId };
  const key = uid(),
    amountMinor = 2377,
    { seat, expectedVersion } = f.selection;
  const op = invited ? 'acceptInvite' : 'apply';
  const original = {
    ...scope,
    operationKey: key,
    intent: op,
    expectedVersion,
    seat,
    receiptContactId,
    quoteId,
    termsVersion,
    priceVersion,
    amountMinor,
    ...(invited ? { applicationId: application.id, applicationVersion: application.revision } : {}),
  };
  const body = {
    expectedVersion,
    ...(invited ? { applicationId: application.id } : { action: 'hold', seat }),
    quoteId,
    receiptContactId,
    termsVersion,
    acceptedAmountMinor: amountMinor,
  };
  const proof = command('open.' + op, key, [JSON.stringify({ op, gameId, body })]);
  if (invited) f.apps.push(application);
  const { read, reserve } = player.seatJournal;
  function record() {
    const orderId = uid(),
      receiptId = uid(),
      applicationId = application.id;
    const applicationVersion = invited ? application.revision + 1 : 1;
    const app = {
      ...application,
      state: 'pending' as const,
      revision: applicationVersion,
      expiresAt: null,
    };
    f.apps.splice(1, 1, app);
    ++f.r.revision;
    const order = {
      orderId,
      orderVersion: 1,
      kind: 'seat',
      seats: [seat],
      amountMinor,
      currency: 'RUB',
      paymentStatus: 'pending',
    };
    const receipt = {
      receiptId,
      orderId,
      applicationId,
      response: {
        gameId,
        stationId,
        bookingId: b.bookingId,
        courtId: b.courtId,
        rosterVersion: f.r.revision,
        myApplication: { applicationId, applicationVersion, seat, state: 'pending' },
        myOrders: [order],
      },
    };
    store.orders.push({ id: orderId, payerId: actorId, contactId: receiptContactId, amountMinor });
    store.receipts.push(receipt);
    return receipt;
  }
  return { f, scope, store, read, reserve, original, record, proof };
}

describe('authenticated personal seat intent', () => {
  it.each([false, true])(
    'reserves once and recovers after a new login (invited=%s)',
    async (invited) => {
      const { f, scope, store, read, reserve, original, record } = await journalFixture(invited);
      const { gameId, operationKey, expectedVersion, seat, amountMinor } = original;
      const ref = { ...scope, operationKey };
      expect(await read(gameId)).toEqual({ ...scope, state: 'clear' });
      expect(await reserve(original)).toEqual({ ...ref, state: 'inserted' });
      expect(store.inserts[0]).toHaveLength(17);
      expect(store.inserts[0]).not.toContain(scope.access.grantId);
      expect(await read(gameId)).toEqual({ ...ref, state: 'unknown' });
      expect(await reserve(original)).toEqual({ ...ref, state: 'existing' });
      await expect(reserve({ ...original, amountMinor: amountMinor + 1 })).rejects.toThrow();
      const next = await f.bind();
      const { access } = await next.directory();
      expect(access.grantId).not.toBe(scope.access.grantId);
      await expect(next.seatJournal.reserve(original)).rejects.toThrow('FORBIDDEN');
      expect(await next.seatJournal.reserve({ ...original, access, operationKey: uid() })).toEqual({
        ...ref,
        access,
        state: 'existing',
      });
      expect(await next.seatJournal.read(gameId)).toEqual({ ...ref, access, state: 'unknown' });
      const { receiptId, orderId, applicationId } = record();
      f.r.revision++;
      f.access.admit = false;
      expect(await next.seatJournal.read(gameId)).toEqual({
        ...ref,
        access,
        state: 'recorded',
        receiptId,
        orderId,
        expectedVersion,
        seat,
        amountMinor,
        ...(invited ? { applicationId } : {}),
      });
      expect(store.inserts).toHaveLength(1);
      expect(
        f.calls.filter((sql) => /insert into|update games|delete from/i.test(sql)),
      ).toHaveLength(1);
      expect(f.calls.findIndex((s) => s.includes('pg_advisory_xact_lock'))).toBeLessThan(
        f.calls.findIndex((s) => s.includes('insert into games.open_seat_intents')),
      );
    },
  );
  it('rejects stale consent, application fields, the wrong owner and forged fields before insertion', async () => {
    const { f, store, original: i, reserve } = await journalFixture(true);
    for (const operationKey of [
      f.sessionId,
      i.access.userId,
      i.access.grantId,
      i.receiptContactId,
      i.gameId,
    ]) {
      await expect(reserve({ ...i, operationKey })).rejects.toThrow('FORBIDDEN');
    }
    for (const delta of [
      { access: { ...i.access, tenantId: uid() } },
      { access: { ...i.access, userId: uid() } },
      { stationId: uid() },
      { operationKey: 'BAD' },
      { intent: 'apply' },
      { extra: 'value' },
      { priceVersion: i.priceVersion + 1 },
      { termsVersion: i.termsVersion + 1 },
      { amountMinor: i.amountMinor + 1 },
      { receiptContactId: uid() },
      { expectedVersion: i.expectedVersion - 1 },
      { quoteId: uid() },
      { applicationVersion: 1 },
      { applicationId: uid() },
      { seat: 3 },
    ])
      await expect(reserve({ ...i, ...delta })).rejects.toThrow();
    f.access.admit = false;
    await expect(reserve(i)).rejects.toThrow('SALE_PROTECTION_UNVERIFIED');
    f.access.admit = true;
    f.application.expiresAt = new Date(f.access.now);
    await expect(reserve(i)).rejects.toThrow('FORBIDDEN');
    expect(store.inserts).toHaveLength(0);
  });
  it('does not turn a prior D07 receipt, foreign collision or a missing original into a permit', async () => {
    const { store, original, proof, reserve, read, f } = await journalFixture();
    store.prior.push({ digest: proof.payloadDigest, stationId: original.stationId, response: {} });
    await expect(reserve(original)).rejects.toThrow();
    store.prior = [];
    store.collision = true;
    await expect(reserve(original)).rejects.toThrow();
    store.orders.push({ payerId: f.subject.actorId });
    await expect(read(original.gameId)).rejects.toThrow();
    expect(store.inserts).toHaveLength(0);
  });
  it('rejects a revoked session, including revocation at commit, and late expiry without replay', async () => {
    for (const expired of [true, false]) {
      const { f, store, original, reserve, read } = await journalFixture();
      f.access.afterCommit = () => {
        if (expired) f.access.now = f.row.expiresAt.getTime();
        else f.access.live = false;
      };
      await expect(reserve(original)).rejects.toThrow(
        expired ? 'SALE_QUOTE_EXPIRED' : 'AUTH_REQUIRED',
      );
      if (!expired) await expect(read(original.gameId)).rejects.toThrow('AUTH_REQUIRED');
      else expect((await read(original.gameId)).state).toBe('unknown');
      expect(store.inserts).toHaveLength(1);
    }
  });
  it('never promotes an unbound D07 result, order, owner or application', async () => {
    const { f, store, original, reserve, read, record } = await journalFixture(true);
    await reserve(original);
    const good = record();
    const unknown = async () => expect((await read(original.gameId)).state).toBe('unknown');
    const bad = structuredClone(good);
    bad.response.myOrders[0]!.amountMinor++;
    for (const row of [
      {},
      bad,
      { ...good, receiptId: good.orderId },
      { ...good, orderId: uid() },
      { ...good, applicationId: uid() },
      ...[
        { stationId: uid() },
        { gameId: uid() },
        { bookingId: uid() },
        { rosterVersion: f.r.revision + 1 },
        { myApplication: { ...good.response.myApplication, applicationVersion: 8 } },
        { myOrders: [...good.response.myOrders, ...good.response.myOrders] },
      ].map((d) => ({ ...good, response: { ...good.response, ...d } })),
    ]) {
      store.receipts = [row];
      await unknown();
    }
    store.receipts = [good, good];
    await unknown();
    store.receipts = [good];
    f.apps[1]!.playerId = uid();
    await unknown();
    f.apps[1]!.playerId = f.subject.actorId;
    store.orders = [];
    await unknown();
  });
});
