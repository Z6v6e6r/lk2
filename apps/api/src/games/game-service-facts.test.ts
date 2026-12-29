import { randomUUID as uuid } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import type {
  LockedSale,
  ServiceRecord,
} from '../../../../packages/database/src/game-service-repository.js';
import { cancelGameSale, type CancellationServices } from './game-cancellation.js';
import {
  participantHistory,
  recordGameSaleAttendance,
  type AttendanceServices,
} from './game-service-facts.js';

const tenantId = uuid(),
  stationId = uuid(),
  courtId = uuid(),
  orderId = uuid(),
  bookingId = uuid(),
  gameId = uuid();
const user = {
  tenantId,
  stationId,
  courtId,
  actorId: uuid(),
  audience: 'user' as const,
  correlationId: uuid(),
};
const desk = { ...user, actorId: uuid(), participantId: uuid(), audience: 'admin' as const };
const guest = { ...desk, participantId: uuid() };
const start = '2030-01-16T15:00:00.000000Z';
const end = '2030-01-16T16:30:00.000001Z';
const before = '2030-01-15T16:30:00.000000Z';
const initial = { expectedVersion: 4, attendanceStatus: 'present', reason: 'initial' };
const complete = { ...initial, attendanceStatus: 'not_marked', serviceStatus: 'provided' };
const cancel = { expectedVersion: 4, reason: 'customer_request' };

function harness(now = before) {
  const sale: LockedSale = {
    orderId,
    bookingId,
    gameId,
    version: 4,
    amountMinor: 10001,
    capturedMinor: 10001,
    refundedMinor: 0,
    reservedMinor: 0,
    payerId: user.actorId,
    sellerId: uuid(),
    sellerProfileId: uuid(),
    sellerProfileVersion: 7,
    termsVersion: 3,
    priceVersion: 4,
    serviceId: uuid(),
    serviceVersion: 2,
    gameState: 'SCHEDULED',
    bookingState: 'confirmed',
    gameVersion: 2,
    bookingVersion: 5,
    startsAt: start,
    endsAt: end,
    now,
    members: [
      { participantId: desk.participantId, userId: user.actorId, role: 'ORGANIZER' },
      { participantId: guest.participantId, userId: uuid(), role: 'PLAYER' },
    ],
    settled: true,
    history: [],
    projection: [],
    cancellation: false,
    receiptPending: false,
  };
  const flags = {
    allowed: true,
    correction: true,
    approved: true,
    legacy: false,
    outboxFail: false,
    late: false,
    revoked: false,
    unknown: false,
  };
  const log: string[] = [];
  const data = {
    sale,
    events: [] as string[],
    receipts: new Map<
      string,
      { id: unknown; digest: unknown; orderId: unknown; version: unknown; result: unknown }
    >(),
  };
  let snapshot = structuredClone(data);
  let current = '';
  const client = {
    release() {},
    query(raw: string, p: unknown[] = []) {
      const sql = raw.replace(/\s+/g, ' ').trim();
      log.push(sql);
      const rows = (...values: unknown[]) => ({
        rows: structuredClone(values),
        rowCount: values.length,
      });
      if (sql === 'begin') {
        snapshot = structuredClone(data);
        return rows();
      }
      if (sql === 'rollback') {
        Object.assign(sale, snapshot.sale);
        data.events = snapshot.events;
        data.receipts = snapshot.receipts;
        return rows();
      }
      if (sql === 'commit' || sql.startsWith('set local') || sql.includes('pg_advisory_xact_lock'))
        return rows();
      if (sql.startsWith('select to_char')) return rows({ now: sale.now });
      expect(p[0]).toBe(tenantId);
      if (sql.includes('set_config')) return rows();
      if (sql.startsWith('select c.payload_digest')) {
        current = JSON.stringify(p);
        return data.receipts.has(current) ? rows(data.receipts.get(current)) : rows();
      }
      if (sql.startsWith('select o.id')) {
        expect(p.slice(1)).toEqual([orderId, stationId, courtId]);
        return flags.legacy ? rows() : rows(sale);
      }
      if (sql.startsWith('select t.state'))
        return rows({ valid: !flags.unknown, state: 'captured' });
      if (sql.startsWith('select b.state')) return rows(sale);
      if (sql.startsWith('select id "participantId"')) return rows(...sale.members);
      if (sql.startsWith('select coalesce'))
        return rows({
          clear: true,
          cancellation: sale.cancellation,
          receiptPending: sale.receiptPending,
        });
      if (sql.startsWith('select a.new_value fact'))
        return rows(...sale.history.map((fact) => ({ fact })));
      if (sql.startsWith('select revision,service_status')) return rows(...sale.projection);
      if (sql.startsWith('select id from audit.audit_log'))
        return sale.history.some((f) => (f as ServiceRecord).correctionEvidenceId === p[1])
          ? rows({})
          : rows();
      if (sql.startsWith('insert into games.sale_attendance')) {
        sale.projection.push({
          revision: Number(p[2]),
          serviceStatus: p[3] as ServiceRecord['serviceStatus'],
          actorId: String(p[4]),
          correctionEvidenceId: p[5] as string | null,
        });
      } else if (sql.startsWith('update games.games')) {
        expect(p.slice(1)).toEqual([gameId, bookingId, sale.gameVersion, user.actorId]);
        sale.gameState = 'CANCELLED';
        sale.gameVersion++;
      } else if (sql.startsWith('update games.sale_bookings')) {
        if (flags.late) return rows();
        expect(p.slice(1)).toEqual([bookingId, sale.bookingVersion, user.actorId]);
        sale.bookingState = 'released';
        sale.bookingVersion++;
      } else if (sql.startsWith('update games.sale_orders')) {
        if (p[2] !== sale.version) return rows();
        sale.version++;
      } else if (sql.startsWith('insert into games.sale_commands')) {
        expect(current).toBe(JSON.stringify([p[0], p[2], p[3], p[4]]));
        data.receipts.set(current, {
          id: p[1],
          digest: p[5],
          orderId: p[6],
          version: p[7],
          result: null,
        });
      } else if (sql.startsWith('insert into audit.audit_log')) {
        const receipt = data.receipts.get(current);
        if (!receipt || receipt.id !== p[1]) throw new Error('receipt expected');
        receipt.result = structuredClone(p[7]);
        if (p[4] === 'game_service_fact') sale.history.push(receipt.result);
        else if (p[4] === 'game_sale_cancellation') sale.cancellation = true;
        else throw new Error('unknown audit');
      } else if (sql.startsWith('insert into audit.outbox_events')) {
        if (flags.outboxFail) throw new Error('sensitive database failure');
        if (flags.revoked) flags.allowed = false;
        data.events.push(String(p[2]));
      } else throw new Error('Unexpected query: ' + sql);
      return rows({});
    },
  };
  const services: AttendanceServices & CancellationServices = {
    pool: { connect: () => Promise.resolve(client) } as unknown as Pool,
    allows: (actor, id, grant) =>
      flags.allowed &&
      actor.tenantId === tenantId &&
      actor.stationId === stationId &&
      actor.courtId === courtId &&
      id === orderId &&
      (grant !== 'correction' || flags.correction),
    approved: (actor, change) =>
      flags.approved &&
      actor.participantId === change.participantId &&
      actor.actorId === change.actorId &&
      change.expectedVersion === sale.version &&
      !!change.correctionEvidenceId,
    evaluate: (source, s) => ({ source, amountMinor: s.amountMinor - s.refundedMinor }),
  };
  const mark = (body: unknown = initial, key = uuid() as string, actor = desk) =>
    recordGameSaleAttendance(services, actor, orderId, key, body);
  const request = (body: unknown = cancel, key = uuid() as string, actor = user) =>
    cancelGameSale(services, actor, orderId, key, body);
  return { services, flags, log, sale, data, mark, request };
}
const conflict = { code: 'SALE_VERSION_CONFLICT' },
  forbidden = { code: 'FORBIDDEN' };
describe('whole-court service and individual attendance', () => {
  it('records two guests independently and closes one service, without fake evidence or another service on replay', async () => {
    const { mark, sale, data } = harness(start);
    await mark();
    await mark({ ...initial, expectedVersion: 5, attendanceStatus: 'absent' }, uuid(), guest);
    expect(sale.projection).toEqual([]);
    const command = { ...complete, expectedVersion: 6, attendanceStatus: 'present' };
    sale.now = '2030-01-16T16:30:00.000000Z';
    await expect(mark(command)).rejects.toMatchObject(conflict);
    sale.now = end;
    const key = uuid();
    const response = await mark(command, key);
    expect(response).toEqual({
      version: 7,
      bookingId,
      attendanceStatus: 'present',
      serviceStatus: 'provided',
    });
    expect(await mark(command, key)).toEqual(response);
    await expect(mark(command, key, guest)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await expect(
      mark({ ...command, expectedVersion: 7, attendanceStatus: 'absent' }, uuid(), guest),
    ).rejects.toMatchObject(conflict);
    expect(sale.projection).toEqual([
      { serviceStatus: 'provided', revision: 1, actorId: desk.actorId, correctionEvidenceId: null },
    ]);
    expect(data.events).toEqual(Array(3).fill('attendance.recorded'));
    expect(
      participantHistory(sale, guest.participantId).map((f) => [
        f.version,
        f.attendanceStatus,
        f.serviceStatus,
      ]),
    ).toEqual([
      [6, 'absent', 'not_provided'],
      [7, 'absent', 'provided'],
    ]);
  });
  it('allows service before a visit and preserves the service when the optional input is omitted', async () => {
    const { mark, sale } = harness(end);
    await mark(complete);
    expect(await mark({ ...initial, expectedVersion: 5 }, uuid(), guest)).toMatchObject({
      version: 6,
      serviceStatus: 'provided',
    });
    expect(sale.projection).toHaveLength(1);
    expect(participantHistory(sale, desk.participantId)).toHaveLength(1);
  });
  it('requires an independent grant, matching evidence and one changed axis even on retry', async () => {
    const { mark, sale, flags, data } = harness(start);
    await mark();
    const change = {
      expectedVersion: 5,
      attendanceStatus: 'absent',
      reason: 'correction',
      correctionEvidenceId: uuid(),
    };
    flags.correction = false;
    await expect(mark(change)).rejects.toMatchObject(forbidden);
    flags.correction = true;
    flags.approved = false;
    await expect(mark(change)).rejects.toMatchObject(forbidden);
    flags.approved = true;
    await expect(mark({ ...change, serviceStatus: 'provided' })).rejects.toMatchObject(conflict);
    const key = uuid();
    await mark(change, key);
    flags.correction = false;
    await expect(mark(change, key)).rejects.toMatchObject(forbidden);
    flags.correction = true;
    await expect(
      mark({ ...change, expectedVersion: 6, attendanceStatus: 'present' }),
    ).rejects.toMatchObject(conflict);
    expect(sale.projection).toHaveLength(0);
    expect(data.events).toEqual([
      'attendance.recorded',
      'attendance.recorded',
      'reconciliation.required',
    ]);
  });
  it('preserves the service trail and calls for reconciliation after correction', async () => {
    const { sale, data, mark } = harness(end);
    await mark(complete);
    const change = { ...complete, expectedVersion: 5, serviceStatus: 'not_provided' };
    await expect(mark(change)).rejects.toMatchObject(conflict);
    const correctionEvidenceId = uuid();
    await mark({ ...change, reason: 'correction', correctionEvidenceId });
    expect(sale.projection[1]).toMatchObject({
      revision: 2,
      correctionEvidenceId,
      serviceStatus: 'not_provided',
    });
    expect(data.events.at(-1)).toEqual('reconciliation.required');
    await expect(mark({ ...complete, expectedVersion: 6 })).rejects.toMatchObject(conflict);
    sale.projection.pop();
    await expect(mark({ ...initial, expectedVersion: 6 })).rejects.toMatchObject(conflict);
  });
  it('rejects pre-start, forged or stale facts and does not trust a previously early service', async () => {
    const { mark, sale } = harness();
    await expect(mark()).rejects.toMatchObject(conflict);
    sale.now = end;
    await expect(mark({ ...initial, participantId: uuid() })).rejects.toMatchObject({
      code: 'INVALID_COMMAND',
    });
    await expect(mark(initial, uuid(), { ...desk, participantId: uuid() })).rejects.toMatchObject(
      forbidden,
    );
    await mark(complete);
    await expect(mark()).rejects.toMatchObject(conflict);
    (sale.history[0] as ServiceRecord).recordedAt = '2030-01-16T16:30:00.000000Z';
    await expect(mark({ ...initial, expectedVersion: 5 })).rejects.toMatchObject(conflict);
  });
});
describe('organizer cancellation decisions', () => {
  it('keeps the original terms and seller and hands off exactly one obligation without moving money', async () => {
    const { request, sale, services, data, log } = harness();
    const key = uuid();
    const decision = await request(cancel, key);
    expect(decision).toMatchObject({
      outcome: 'cancelled',
      version: 5,
      release: 'released',
      orderId,
      bookingId,
      gameId,
      source: { sellerId: sale.sellerId, sellerProfileVersion: 7, termsVersion: 3 },
      refund: { expectedVersion: 5, amountMinor: 10001, currency: 'RUB', reason: 'cancellation' },
    });
    expect(decision.decisionId).toBe([...data.receipts.values()][0]?.id);
    expect(sale).toMatchObject({
      bookingState: 'released',
      gameState: 'CANCELLED',
      refundedMinor: 0,
      reservedMinor: 0,
      capturedMinor: 10001,
    });
    services.evaluate = () => {
      throw new Error('must not reprice');
    };
    sale.refundedMinor = 10001;
    sale.version++;
    expect(await request(cancel, key)).toEqual(decision);
    await expect(request({ ...cancel, expectedVersion: 6 })).rejects.toMatchObject(conflict);
    await expect(request({ ...cancel, expectedVersion: 6 }, key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(data.events).toEqual(['game.cancelled.v1', 'booking.cancelled']);
    expect(log.join(' ')).not.toMatch(
      /(?:insert into|update) games\.sale_(refunds|protection|attempts|documents)/,
    );
    const origin = log.find((q) => q.startsWith('select o.id'));
    expect(origin).toContain("c.operation='createGameOrder'");
    expect(origin).toContain("h.mode='PREBLOCKED'");
    expect(origin).toContain('p.profile_version=q.profile_version');
    expect(origin).not.toContain('revoked_at');
  });
  it('never restores a completed or elapsed interval for sale', async () => {
    const { sale, request, mark, data } = harness(end);
    await mark(complete);
    sale.gameState = 'FINISHED';
    const result = await request({ ...cancel, expectedVersion: 5 });
    expect(result).toMatchObject({
      outcome: 'review',
      reason: 'service',
      refund: null,
      release: 'retained',
    });
    expect(sale.gameState).toBe('FINISHED');
    expect(sale.bookingState).toBe('confirmed');
    expect(sale.projection[0]?.serviceStatus).toBe('provided');
    expect(data.events).toEqual(['attendance.recorded', 'reconciliation.required']);
    expect(await harness(start).request()).toMatchObject({ outcome: 'review', reason: 'schedule' });
  });
  it('keeps an active visit, correction and service available after a disputed cancellation', async () => {
    const { mark, request, sale } = harness(start);
    expect(await request()).toMatchObject({ outcome: 'review', release: 'retained', refund: null });
    await mark({ ...initial, expectedVersion: 5 });
    await mark({
      ...initial,
      expectedVersion: 6,
      attendanceStatus: 'absent',
      reason: 'correction',
      correctionEvidenceId: uuid(),
    });
    sale.now = end;
    expect(
      await mark({ ...complete, expectedVersion: 7, attendanceStatus: 'absent' }),
    ).toMatchObject({ serviceStatus: 'provided', version: 8 });
    await expect(request({ ...cancel, expectedVersion: 8 })).rejects.toMatchObject(conflict);
    expect(sale.projection).toHaveLength(1);
    const released = harness();
    expect((await released.request()).outcome).toBe('cancelled');
    released.sale.now = end;
    await expect(released.mark({ ...complete, expectedVersion: 5 })).rejects.toMatchObject(
      conflict,
    );
  });
  it('waits for fiscal close of an earlier partial return before binding a cancellation version', async () => {
    const { request, sale, data, log } = harness();
    sale.refundedMinor = 2000;
    sale.receiptPending = true;
    const key = uuid();
    await expect(request(cancel, key)).rejects.toMatchObject({ code: 'SALE_PAYMENT_UNRESOLVED' });
    expect(log.some((q) => q.includes("k.operation='closeGameSaleRefund'"))).toBe(true);
    expect(data.receipts.size).toBe(0);
    expect(sale).toMatchObject({ version: 4, gameState: 'SCHEDULED', bookingState: 'confirmed' });
    sale.receiptPending = false;
    expect(await request(cancel, key)).toMatchObject({
      outcome: 'cancelled',
      refund: { amountMinor: 8001, expectedVersion: 5 },
    });
  });
  it('routes disputed rules, changed merchant, excess amounts and unresolved money to a single review', async () => {
    for (const mode of ['unavailable', 'merchant', 'excess', 'pending', 'unverified']) {
      const { services, sale, data, request, flags } = harness();
      if (mode === 'unavailable') services.evaluate = () => null;
      if (mode === 'merchant')
        services.evaluate = (source) => ({
          source: { ...source, sellerId: uuid() },
          amountMinor: 1,
        });
      if (mode === 'excess') {
        sale.refundedMinor = 1;
        services.evaluate = (source) => ({ source, amountMinor: 10001 });
      }
      if (mode === 'pending') sale.reservedMinor = 1;
      if (mode === 'unverified') flags.unknown = true;
      const key = uuid();
      const result = await request(cancel, key);
      expect(result).toMatchObject({ outcome: 'review', release: 'retained', refund: null });
      expect(await request(cancel, key)).toEqual(result);
      await expect(request({ ...cancel, expectedVersion: 5 })).rejects.toMatchObject(conflict);
      expect(sale.bookingState).toBe('confirmed');
      expect(data.events).toEqual(['reconciliation.required']);
    }
  });
  it('accepts a bounded partial entitlement or a policy with zero entitlement without a refund command', async () => {
    for (const amountMinor of [0, 5000]) {
      const { services, request, sale } = harness();
      sale.refundedMinor = 2000;
      services.evaluate = (source) => ({ source, amountMinor });
      const result = await request();
      expect(result.outcome).toBe('cancelled');
      expect(result.refund?.amountMinor ?? null).toEqual(amountMinor || null);
      expect(sale.refundedMinor).toEqual(2000);
    }
  });
  it('does not redirect a legacy order and rejects another payer, tenant, station, unverified authority or injected policy', async () => {
    const { request, data, flags } = harness();
    for (const actor of [
      { ...user, actorId: uuid() },
      { ...user, tenantId: uuid() },
      { ...user, stationId: uuid() },
    ])
      await expect(request(cancel, uuid(), actor)).rejects.toMatchObject(forbidden);
    await expect(request({ ...cancel, amountMinor: 1 })).rejects.toMatchObject({
      code: 'INVALID_COMMAND',
    });
    flags.legacy = true;
    await expect(request()).rejects.toMatchObject(forbidden);
    flags.legacy = false;
    flags.allowed = false;
    await expect(request()).rejects.toMatchObject(forbidden);
    expect(data.receipts.size).toBe(0);
  });
  it('rolls back a late release, revoked access, or lost outbox as one transaction', async () => {
    for (const mode of ['late', 'revoked', 'outboxFail'] as const) {
      const { flags, request, data, sale } = harness();
      flags[mode] = true;
      await expect(request()).rejects.toMatchObject({
        code:
          mode === 'late'
            ? 'SALE_VERSION_CONFLICT'
            : mode === 'revoked'
              ? 'FORBIDDEN'
              : 'SALE_SLOT_UNAVAILABLE',
      });
      expect(sale).toMatchObject({
        gameState: 'SCHEDULED',
        bookingState: 'confirmed',
        version: 4,
        cancellation: false,
      });
      expect(data.receipts.size).toBe(0);
      expect(data.events).toEqual([]);
    }
    const { mark, flags, sale } = harness(end);
    flags.outboxFail = true;
    await expect(mark(complete)).rejects.toMatchObject({ code: 'SALE_SLOT_UNAVAILABLE' });
    expect(sale.projection).toEqual([]);
    expect(sale.history).toEqual([]);
  });
});
