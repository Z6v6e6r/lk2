import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { command } from '../local-orders/order.js';
import { close, scenario, worker } from '../share-settlement/scenario.test-fixture.js';
import { mutations, type OpenOptions } from './contract.js';
import { registerOpenSeats, readOpenCreation, readOpenInvite, observeOpenSeat } from './routes.js';
import { state, view, storedStatus } from './book.js';
import { recordObservation } from './settlement.js';
import { Store, type Loaded } from './store.js';

function setup() {
  const s = scenario();
  const { tenantId, stationId } = s.tx.book.binding;
  const actor = { tenantId, stationId, actorId: s.organizer.actorId, tenantKey: 'test' };
  const connect = vi.fn(() => {
    throw Error('UNEXPECTED_ACCESS');
  });
  const options: OpenOptions = {
    environment: 'local',
    pool: { connect } as unknown as Pool,
    authorize: () => Promise.resolve(actor),
    authorizeWorker: () => Promise.resolve(false),
    canReadInvite: () => Promise.resolve(false),
    canReadCreation: () => Promise.resolve(false),
    verifiedContact: () => Promise.resolve(null),
    port: s.seat(1).source.port,
    sellerName: 'Test',
    admit: () => true,
    benefit: () => ({ state: 'none' }),
  };
  return { ...s, options, actor, connect };
}
const create = () => ({
  holdId: uid(),
  quoteId: uid(),
  termsVersion: 1,
  acceptedAmountMinor: 2501,
  receiptContactId: uid(),
});
const user = '/user/api/v1/test/game-sales/open-games';
const admin = '/admin/api/v1/test/game-sales/open-games';
describe('D07 routes fail closed before acquiring storage', () => {
  it('permits only synthetic local/ci composition and rejects clock substitution outside local', () => {
    const { options } = setup();
    expect(() =>
      registerOpenSeats(Fastify(), { ...options, environment: 'production' as 'local' }),
    ).toThrow('OPEN_SEATS_TEST_ONLY');
    expect(() =>
      registerOpenSeats(Fastify(), { ...options, environment: 'ci', testNow: () => new Date() }),
    ).toThrow('OPEN_SEATS_TEST_ONLY');
  });
  it('never accepts authority, a missing key or station selectors in customer requests', async () => {
    const app = Fastify();
    const { options, connect } = setup();
    registerOpenSeats(app, options);
    for (const [suffix, body, key] of [
      ['', create(), ''],
      ['', { ...create(), payerId: uid() }, uid()],
      ['?stationId=' + uid(), create(), uid()],
      [
        '/' + uid() + '/applications',
        { expectedVersion: 2, action: 'queue', receiptContactId: uid() },
        uid(),
      ],
      ['/' + uid() + '/top-ups', { expectedVersion: 1, seats: [1, 1] }, uid()],
    ] as const) {
      const r = await app.inject({
        url: user + suffix,
        method: 'POST',
        payload: body,
        headers: { 'idempotency-key': key },
      });
      expect(r.statusCode).toBe(400);
      expect(r.headers['cache-control']).toContain('no-store');
      expect(r.json<{ correlationId: string }>().correlationId).toBeTruthy();
    }
    expect(connect).not.toHaveBeenCalled();
    await app.close();
  });
  it('requires a current principal with the exact tenant, including permission to read and invite', async () => {
    const app = Fastify();
    const { options, actor, connect } = setup();
    registerOpenSeats(app, options);
    options.authorize = () => Promise.resolve(null);
    expect((await app.inject(user + '/' + uid())).statusCode).toBe(401);
    options.authorize = () => Promise.resolve({ ...actor, tenantKey: 'other' });
    expect((await app.inject(user + '/' + uid())).statusCode).toBe(403);
    options.authorize = (_request, scope) =>
      Promise.resolve(scope === 'game_sales.roster.invite' ? actor : null);
    const r = await app.inject({
      url: admin + '/' + uid() + '/invitations',
      method: 'POST',
      payload: { expectedVersion: 2, applicationId: uid(), seat: 3 },
      headers: { 'idempotency-key': uid() },
    });
    expect(r.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
    await app.close();
  });
  it('does not expose journal or worker operations as HTTP actions', async () => {
    const app = Fastify();
    const { options, actor, connect } = setup();
    registerOpenSeats(app, options);
    for (const path of ['/pay', '/capture', '/refund', '/expire', '/reconcile']) {
      expect(
        (await app.inject({ url: user + '/' + uid() + path, method: 'POST' })).statusCode,
      ).toBe(404);
    }
    const read = vi.fn();
    await expect(observeOpenSeat(options, actor, uid(), uid(), uid(), read)).rejects.toThrow(
      'FORBIDDEN',
    );
    await expect(readOpenCreation(options, actor, create(), uid())).rejects.toThrow('FORBIDDEN');
    await expect(readOpenInvite(options, actor, uid(), uid())).rejects.toThrow('FORBIDDEN');
    expect(connect).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await app.close();
  });
});
describe('D07 serialized receipts, versions and privacy', () => {
  it('replays only the exact authorized create and rejects a different contact or hold', async () => {
    const { actor, options } = setup();
    const gameId = uid(),
      key = uid(),
      body = create();
    const input = mutations.parse({ op: 'create', body });
    const cmd = command('open.create', key, [JSON.stringify(input)]);
    const sql: string[] = [];
    const db = {
      query: (q: string, args: unknown[]) => {
        sql.push(q);
        if (q.includes('from games.sale_commands')) {
          expect(args.slice(0, 4)).toEqual([
            actor.tenantId,
            actor.actorId,
            'open.create',
            cmd.keyDigest,
          ]);
          return {
            rows: [
              {
                digest: cmd.payloadDigest,
                stationId: actor.stationId,
                response: { gameId, myOrders: [{ orderId: uid() }] },
              },
            ],
          };
        }
        return { rows: [{}] };
      },
      release: vi.fn(),
    };
    options.pool = { connect: () => Promise.resolve(db) } as unknown as Pool;
    options.canReadCreation = () => Promise.resolve(true);
    expect(await readOpenCreation(options, actor, body, key)).toEqual({ gameId });
    for (const changed of [
      { holdId: uid() },
      { quoteId: uid() },
      { receiptContactId: uid() },
      { acceptedAmountMinor: 2502 },
    ]) {
      await expect(readOpenCreation(options, actor, { ...body, ...changed }, key)).rejects.toThrow(
        'SALE_VERSION_CONFLICT',
      );
    }
    await expect(
      readOpenCreation(options, { ...actor, stationId: uid() }, body, key),
    ).rejects.toThrow('SALE_VERSION_CONFLICT');
    expect(sql.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(sql.filter((q) => q === 'rollback')).toHaveLength(5);
    expect(sql.some((q) => /insert into|update games|delete from/i.test(q))).toBe(false);
  });
  it('rechecks the original invitation permissions after reading the receipt and never posts', async () => {
    const { options, actor } = setup();
    const gameId = uid(),
      key = uid(),
      body = { expectedVersion: 5, applicationId: uid(), seat: 2 };
    const sql: string[] = [];
    const db = {
      query: (q: string, args: unknown[]) => {
        sql.push(q);
        if (q.includes('from games.open_command_results')) {
          expect(args.slice(0, 4)).toEqual([
            actor.tenantId,
            actor.actorId,
            actor.stationId,
            gameId,
          ]);
          return { rows: [{ invitation: body, revision: 6 }] };
        }
        return { rows: [{}] };
      },
      release: vi.fn(),
    };
    options.pool = { connect: () => Promise.resolve(db) } as unknown as Pool;
    options.canReadInvite = () => Promise.resolve(true);
    expect(await readOpenInvite(options, actor, gameId, key)).toEqual({
      ...body,
      rosterVersion: 6,
    });
    let checks = 0;
    options.canReadInvite = () => Promise.resolve(++checks === 1);
    await expect(readOpenInvite(options, actor, gameId, key)).rejects.toThrow('FORBIDDEN');
    expect(sql.at(-1)).toBe('rollback');
    expect(sql.some((q) => /insert into|update games|delete from/i.test(q))).toBe(false);
  });
  it('shows only own orders, masks all payer data for the shift and suppresses top-up on uncertainty', () => {
    const { tx, sell, seat, actor, options } = setup();
    const a = sell(1),
      b = sell(2),
      c = seat(3).begin();
    const { terms } = tx.book;
    const db = new Store({} as never, actor, options);
    const s = {
      b: {
        organizerId: actor.actorId,
        bookingId: terms.bookingId,
        courtId: tx.book.binding.courtId,
        startsAt: new Date(terms.startsAt),
      },
      r: {
        state: 'recruiting',
        revision: tx.book.rosterVersion,
        gameId: terms.gameId,
        closesAt: new Date(close),
        topupUntil: new Date(close + 900000),
        seatVersions: [2, 2, 2, 1],
      },
      apps: [a, b, c].map((o) => {
        if (o.assignment.kind !== 'seat') throw Error('expected seat');
        return {
          id: o.assignment.applicationId,
          seat: o.assignment.seat,
          playerId: o.payerId,
          state: o.paymentStatus === 'captured' ? 'paid' : 'pending',
          revision: 1,
        };
      }),
      orders: [a, b, c].map((o) => ({
        payerId: o.payerId,
        id: o.payment.orderId,
        state: storedStatus(o),
        revision: 1,
        documentIds: [uid()],
        snapshot: { order: o },
      })),
    } as unknown as Loaded;
    const own = view(db, s, tx, false);
    expect(own).toMatchObject({
      myOrders: [{ orderId: a.payment.orderId }],
      myApplication: { seat: 1 },
    });
    expect(JSON.stringify(own)).not.toContain(b.payment.orderId);
    const desk = view(db, s, tx, true);
    expect(desk).not.toHaveProperty('myOrders');
    expect(desk).not.toHaveProperty('myApplication');
    expect(JSON.stringify(desk)).not.toContain(b.payerId);
    tx.now = close;
    expect(state(tx, s)).toBe('reconciling');
    expect(view(db, s, tx, false)).not.toHaveProperty('topUpOffer');
  });
  it.each([1, 2, 3])('reconciles an accepted top-up when %i personal shares were paid', (count) => {
    const { tx, sell, topup, observe } = setup();
    for (let n = 1; n <= count; n++) sell(n);
    tx.now = close;
    const s = { r: { state: 'reconciling', declinedOffer: false } } as Loaded;
    expect(state(tx, s)).toBe('topup');
    const order = topup().begin();
    expect(state(tx, s)).toBe('reconciling');
    observe(order, 'unknown');
    expect(state(tx, s)).toBe('reconciling');
    observe(order);
    expect(state(tx, s)).toBe(count === 1 ? 'converted' : 'confirmed');
  });
  it.each([300000, 300001])(
    'keeps the top-up but rejects oversized coverage at %i ms',
    async (lifetime) => {
      const { tx, sell, topup, options, actor } = setup();
      sell(1);
      sell(2);
      tx.now = close;
      const o = topup().begin();
      options.testNow = () => new Date(tx.now);
      const query = (q: string) =>
        q.includes('from games.sale_protection')
          ? {
              rows: [
                {
                  state: 'VERIFIED',
                  revision: 2,
                  evidenceId: uid(),
                  verifiedAt: new Date(tx.now - 1000),
                  validUntil: new Date(tx.now - 1000 + lifetime),
                },
              ],
            }
          : { rowCount: 1 };
      const db = new Store({ query } as never, actor, options);
      const s = {
        b: { enabled: true, state: 'confirmed', protectionRevision: 1, intervalId: uid() },
        r: { gameId: tx.book.terms.gameId, state: 'reconciling' },
      } as unknown as Loaded;
      const source = {
        order: o.payment,
        revision: 1,
        bankId: uid(),
        paymentStatus: 'captured' as const,
        requiresReconciliation: false,
      };
      expect(await recordObservation(db, s, tx, worker, o, source)).toBe(true);
      expect(o.paymentStatus).toBe('captured');
      expect(o.detached).toBe(lifetime === 300000 ? null : 'late');
      expect(state(tx, s)).toBe(lifetime === 300000 ? 'confirmed' : 'reconciling');
    },
  );

  it('never restores an explicitly declined top-up after reading the roster again', () => {
    const { tx, sell } = setup();
    sell(1);
    sell(2);
    tx.now = close;
    expect(state(tx, { r: { state: 'reconciling', declinedOffer: true } } as Loaded)).toBe(
      'reconciling',
    );
  });
  it('reports the rejected initial share for review without freeing an unresolved organizer hold', () => {
    const { tx, seat, observe } = setup();
    const order = seat(1).begin();
    const s = { r: { state: 'draft' } } as Loaded;
    observe(order, 'unknown');
    expect(state(tx, s)).toBe('draft');
    observe(order, 'declined');
    expect(state(tx, s)).toBe('reconciling');
  });
  it.each(['VERIFIED', 'LOST', 'declined'])(
    'retains existing journal outcome when new sales are stopped, %s',
    async (edge) => {
      const { tx, seat, options, actor } = setup();
      const order = seat(1).begin();
      if (order.assignment.kind !== 'seat') throw Error('seat');
      const applicationId = order.assignment.applicationId;
      const admit = vi.fn(() => false);
      options.admit = admit;
      options.testNow = () => new Date(tx.now);
      const sql: string[] = [];
      const query = (q: string) => {
        sql.push(q);
        if (q.includes('from games.sale_protection'))
          return {
            rows: [
              {
                revision: 1,
                evidenceId: uid(),
                state: edge,
                verifiedAt: new Date(tx.now - 1000),
                validUntil: new Date(tx.now + 60000),
              },
            ],
          };
        return { rowCount: 1 };
      };
      const db = new Store({ query } as never, actor, options);
      const s = {
        r: { gameId: tx.book.terms.gameId, state: 'draft', seatVersions: [1, 1, 1, 1] },
        b: {
          state: 'payment_pending',
          enabled: true,
          protectionRevision: 1,
          bookingId: tx.book.terms.bookingId,
          intervalId: uid(),
          organizerId: actor.actorId,
        },
        apps: [
          { id: applicationId, state: 'pending', playerId: actor.actorId, seat: 1, revision: 1 },
        ],
      } as unknown as Loaded;
      const source = {
        order: order.payment,
        revision: 1,
        bankId: uid(),
        paymentStatus: edge === 'declined' ? ('declined' as const) : ('captured' as const),
        requiresReconciliation: false,
      };
      expect(await recordObservation(db, s, tx, worker, order, source)).toBe(true);
      expect(admit).not.toHaveBeenCalled();
      expect(order.paymentStatus).toBe(source.paymentStatus);
      expect(order.detached).toBe(edge === 'LOST' ? 'late' : null);
      expect(sql.some((q) => q.includes('update games.open_attempts'))).toBe(true);
      expect(sql.some((q) => q.includes("set state='review'"))).toBe(edge !== 'VERIFIED');
      expect(sql.some((q) => q.includes("set lifecycle_state='SCHEDULED'"))).toBe(
        edge === 'VERIFIED',
      );
      expect(state(tx, s)).toBe(edge === 'VERIFIED' ? 'recruiting' : 'reconciling');
    },
  );
  it('fences split and whole-court orders in either insertion order on the same booking', () => {
    const sql = readFileSync(
      new URL(
        '../../../../../packages/database/migrations/0149_open_game_commands.sql',
        import.meta.url,
      ),
      'utf8',
    );
    expect(sql).toMatch(
      /from games\.sale_bookings where tenant_id=new.tenant_id and id=new.booking_id for update/,
    );
    expect(sql).toContain('on games.sale_orders for each row');
    expect(sql).toContain('on games.open_rosters for each row');
    expect(sql.match(/force row level security/g)).toHaveLength(2);
    expect(sql.match(/app.open_actor_id/g)).toHaveLength(2);
    expect(sql).not.toMatch(/\bgrant\b|\brevoke\b|security definer|drop table|truncate/i);
  });
});
