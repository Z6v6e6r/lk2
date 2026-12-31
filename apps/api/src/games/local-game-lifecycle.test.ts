import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { expect, it } from 'vitest';
import {
  changeLocalGame,
  prepareLocalGamePayment,
  type LocalGameServices,
} from './local-game-lifecycle.js';

const user = {
  tenantId: randomUUID(),
  actorId: randomUUID(),
  stationId: randomUUID(),
  courtId: randomUUID(),
  correlationId: randomUUID(),
  audience: 'user' as const,
};
const worker = { ...user, actorId: randomUUID(), audience: 'worker' as const };
const friend = randomUUID();
const holdId = randomUUID();
const quoteId = randomUUID();
const orderId = randomUUID();
const at = new Date('2030-01-15T09:00:00Z');
const draft = { action: 'draft', holdId, quoteId, expectedHoldVersion: 1, inviteeIds: [friend] };
const target = (gameId: string) => ({ gameId, holdId, orderId, expectedGameVersion: 1 });
const payment = (gameId: string) => ({ ...target(gameId), expectedOrderVersion: 3 });
const confirm = (gameId: string) => ({ ...payment(gameId), action: 'confirm' });
const cancel = (gameId: string) => ({ ...target(gameId), action: 'cancel' });
const expire = (gameId: string) => ({ ...target(gameId), action: 'expire' });

function observation(state: string) {
  const id = randomUUID();
  return {
    id,
    state,
    merchantReference: id,
    observedId: id,
    observedState: state,
    amountMinor: 800000,
    review: false,
    finalDeclineEvidence: state === 'declined' ? (randomUUID() as string) : null,
  };
}

// SQL protocol double. No PostgreSQL connection or provider. The real adapter
// controls statement order, tenant bindings, row counts, audit and rollback.
function setup() {
  const initial = {
    booking: {
      id: randomUUID(),
      payerId: user.actorId,
      quoteId,
      intervalId: randomUUID(),
      state: 'held',
      version: 1,
      amountMinor: 800000,
      startsAt: new Date('2030-01-16T15:00:00Z'),
      endsAt: new Date('2030-01-16T16:30:00Z'),
      blockedUntil: new Date('2030-01-16T16:40:00Z'),
      expiresAt: new Date('2030-01-15T09:05:00Z'),
      quoteExpiresAt: new Date('2030-01-15T09:06:00Z'),
      active: true,
      published: true,
      timeZone: 'Europe/Moscow',
      poolVersion: 1,
      mappingVersion: 1,
      protectionRevision: 1,
    },
    game: undefined as { id: string; state: string; version: number; correct: boolean } | undefined,
    attempts: [] as ReturnType<typeof observation>[],
    order: undefined as
      | {
          id: string;
          gameId: string;
          bookingId: string;
          payerId: string;
          quoteId: string;
          capturedMinor: number;
          amountMinor: number;
          refundedMinor: number;
          reservedMinor: number;
          version: number;
        }
      | undefined,
    invited: [] as string[],
    issued: [] as string[],
    events: [] as string[],
    organizer: '',
    scheduled: 0,
    receipts: new Map<string, { digest: unknown; result: unknown }>(),
  };
  const log: string[] = [];
  const flags = {
    allowed: true,
    covered: true,
    proof: true,
    block: false,
    race: false,
    outboxFail: false,
  };
  let data = initial;
  let before = structuredClone(initial);
  let current = '';
  const client = {
    release() {},
    query(raw: string, p: unknown[] = []) {
      const sql = raw.replace(/\s+/g, ' ').trim();
      log.push(sql);
      // pg materializes row snapshots. A later update must not mutate an earlier result.
      const rows = (...values: unknown[]) => ({
        rows: structuredClone(values),
        rowCount: values.length,
      });
      if (sql === 'begin') {
        before = structuredClone(data);
        return rows();
      }
      if (sql === 'rollback') {
        data = before;
        return rows();
      }
      if (sql === 'commit' || sql.startsWith('set local') || sql.includes('pg_advisory_xact_lock'))
        return rows();
      expect(p[0]).toBe(user.tenantId);
      if (sql.includes('set_config')) return rows();
      if (sql.startsWith('select c.payload_digest')) {
        current = JSON.stringify(p);
        const old = data.receipts.get(current);
        return old ? rows(old) : rows();
      }
      if (sql.startsWith('select o.id,')) {
        expect(p.slice(1)).toEqual([holdId, user.courtId]);
        return data.order ? rows(data.order) : rows();
      }
      if (sql.startsWith('select t.id,')) return rows(...data.attempts);
      if (sql.startsWith('select b.id,')) {
        expect(p.slice(1)).toEqual([holdId, user.courtId, user.stationId]);
        return rows(data.booking);
      }
      if (sql.startsWith('select id from games.sale_orders'))
        return flags.race
          ? rows({ id: randomUUID() })
          : data.order
            ? rows({ id: data.order.id })
            : rows();
      if (sql.startsWith('select g.id,')) return data.game ? rows(data.game) : rows();
      if (sql.startsWith('select clock_timestamp()')) return rows({ valid: flags.proof, now: at });
      if (sql.startsWith('select recipient_user_id'))
        return rows(...data.invited.map((id) => ({ id })));
      if (sql.startsWith('select u.id from identity.users'))
        return flags.block ? rows() : rows({ id: friend });
      if (sql.startsWith('insert into games.games ')) {
        expect(p.slice(2, 6)).toEqual([
          user.actorId,
          user.stationId,
          user.courtId,
          data.booking.id,
        ]);
        data.game = { id: String(p[1]), state: 'DRAFT', version: 1, correct: true };
      } else if (sql.startsWith('insert into games.participations')) data.organizer = String(p[2]);
      else if (sql.startsWith('insert into games.friend_invitations'))
        data.invited = p[2] as string[];
      else if (sql.startsWith('update games.friend_invitations')) data.issued = p[2] as string[];
      else if (sql.startsWith('update games.games') && data.game) {
        data.game.state = sql.includes("lifecycle_state='SCHEDULED'") ? 'SCHEDULED' : 'CANCELLED';
        data.game.version++;
      } else if (sql.startsWith('update games.participations'))
        data.organizer = sql.includes("'PAID'") ? 'paid' : 'left';
      else if (sql.startsWith('insert into games.scheduled_commands')) {
        data.scheduled += 2;
        return rows({}, {});
      } else if (sql.startsWith('update games.sale_bookings')) data.booking.state = 'released';
      else if (sql.startsWith('insert into games.sale_commands')) {
        data.receipts.set(current, { digest: p[5], result: null });
      } else if (sql.startsWith('insert into audit.audit_log')) {
        const receipt = data.receipts.get(current);
        if (!receipt) throw new Error('receipt expected');
        receipt.result = p[6];
      } else if (sql.startsWith('insert into audit.outbox_events')) {
        if (flags.outboxFail) throw new Error('sensitive database failure');
        data.events.push(String(p[2]));
      } else throw new Error('Unexpected SQL: ' + sql);
      return rows({});
    },
  };
  const services: LocalGameServices = {
    pool: { connect: () => Promise.resolve(client) } as unknown as Pool,
    authorized: (s) =>
      flags.allowed &&
      s.tenantId === user.tenantId &&
      s.stationId === user.stationId &&
      s.courtId === user.courtId,
    covered: (_, interval) =>
      flags.covered && interval.blockedUntil.getTime() === data.booking.blockedUntil.getTime(),
  };
  function change(
    input: unknown,
    actor: typeof user | typeof worker = user,
    key: string = randomUUID(),
  ) {
    return changeLocalGame(services, actor, key, input);
  }
  async function attach() {
    const { gameId } = await change(draft);
    data.order = {
      id: orderId,
      gameId,
      bookingId: data.booking.id,
      payerId: user.actorId,
      quoteId,
      amountMinor: 800000,
      capturedMinor: 0,
      reservedMinor: 0,
      refundedMinor: 0,
      version: 3,
    };
    return gameId;
  }
  async function capture() {
    const gameId = await attach();
    data.booking.state = 'confirmed';
    if (data.order) data.order.capturedMinor = 800000;
    data.attempts.push(observation('captured'));
    return gameId;
  }
  return {
    get data() {
      return data;
    },
    flags,
    services,
    change,
    attach,
    capture,
    log,
  };
}

it('persists one private draft, one organizer and unissued invitations; duplicate keys do not create a second game', async () => {
  const db = setup(),
    key = randomUUID();
  const first = await db.change(draft, user, key);
  expect(first).toMatchObject({ state: 'DRAFT', version: 1 });
  expect(await db.change(draft, user, key)).toEqual(first);
  await expect(db.change({ ...draft, inviteeIds: [] }, user, key)).rejects.toThrow(
    'IDEMPOTENCY_KEY_REUSED',
  );
  await expect(db.change(draft)).rejects.toThrow('SALE_VERSION_CONFLICT');
  expect(db.data).toMatchObject({
    organizer: user.actorId,
    invited: [friend],
    issued: [],
    events: ['game.created.v1'],
    scheduled: 0,
  });
  expect(db.log.filter((s) => s.startsWith('insert into games.games'))).toHaveLength(1);
  expect(db.log.join(' ')).not.toMatch(
    /provisioning\.advance|integration\.|viva|insert into games.sale_attempts/i,
  );
});

it.each([
  { inviteeIds: [friend, friend] },
  { inviteeIds: [user.actorId] },
  { inviteeIds: Array.from({ length: 4 }, () => randomUUID()) },
  { paymentMode: 'SPLIT' },
  { actorId: randomUUID() },
  { gameId: randomUUID() },
  { expectedHoldVersion: 2 },
  { quoteId: randomUUID() },
])('rejects forged draft fields or stale identity %j', async (delta) => {
  const db = setup();
  await expect(db.change({ ...draft, ...delta })).rejects.toThrow();
  expect(db.data.game).toBeUndefined();
});

it('rejects blocked invitations and rechecks the pair before issuance', async () => {
  const db = setup();
  db.flags.block = true;
  await expect(db.change(draft)).rejects.toThrow('FORBIDDEN');
  db.flags.block = false;
  const gameId = await db.capture();
  db.flags.block = true;
  await db.change(confirm(gameId), worker);
  expect(db.data.issued).toEqual([]);
});

it('provides only the current L08 request after fresh coverage, never a bank URL or payment mutation', async () => {
  const db = setup(),
    gameId = await db.attach();
  expect(await prepareLocalGamePayment(db.services, user, payment(gameId))).toEqual({
    orderId,
    expectedVersion: 3,
  });
  for (const delta of [
    { gameId: randomUUID() },
    { orderId: randomUUID() },
    { expectedOrderVersion: 4 },
    { paymentStatus: 'captured' },
  ]) {
    await expect(
      prepareLocalGamePayment(db.services, user, { ...payment(gameId), ...delta }),
    ).rejects.toThrow();
  }
  db.flags.covered = false;
  await expect(prepareLocalGamePayment(db.services, user, payment(gameId))).rejects.toThrow(
    'SALE_PROTECTION_UNVERIFIED',
  );
  db.flags.covered = true;
  db.data.booking.expiresAt = at;
  await expect(prepareLocalGamePayment(db.services, user, payment(gameId))).rejects.toThrow(
    'SALE_HOLD_EXPIRED',
  );
  expect(db.data.events).toEqual(['game.created.v1']);
});

it('confirms once using the committed captured amount and an occupied court, even after the initial hold deadline', async () => {
  const db = setup(),
    gameId = await db.capture(),
    key = randomUUID();
  db.data.booking.expiresAt = at;
  db.log.length = 0;
  const scheduled = await db.change(confirm(gameId), worker, key);
  expect(scheduled.state).toBe('SCHEDULED');
  expect(await db.change(confirm(gameId), worker, key)).toEqual(scheduled);
  await expect(db.change(confirm(gameId), worker)).rejects.toThrow('SALE_VERSION_CONFLICT');
  expect(db.data).toMatchObject({
    organizer: 'paid',
    issued: [friend],
    scheduled: 2,
    events: ['game.created.v1', 'game.scheduled.v1'],
  });
  const locks = db.log.filter((q) => q.includes('for update of')).slice(0, 4);
  expect(locks.map((q) => q.match(/for update of (\w)/)?.[1])).toEqual(['o', 't', 'b', 'g']);
});

it.each([
  'coverage',
  'lost',
  'missing capture',
  'amount',
  'review',
  'refund',
  'released',
  'foreign payer',
  'inconsistent attempt',
])('does not confirm when there is a conflict: %s', async (reason) => {
  const db = setup(),
    gameId = await db.capture();
  const order = db.data.order!,
    attempt = db.data.attempts[0]!;
  if (reason === 'coverage') db.flags.covered = false;
  if (reason === 'lost') db.flags.proof = false;
  if (reason === 'missing capture') db.data.attempts = [];
  if (reason === 'amount') order.capturedMinor--;
  if (reason === 'review') attempt.review = true;
  if (reason === 'refund') order.reservedMinor = 1;
  if (reason === 'released') db.data.booking.state = 'released';
  if (reason === 'foreign payer') order.payerId = randomUUID();
  if (reason === 'inconsistent attempt') attempt.observedId = randomUUID();
  await expect(db.change(confirm(gameId), worker)).rejects.toThrow();
  expect(db.data.game?.state).toBe('DRAFT');
  expect(db.data.issued).toEqual([]);
});

it('rejects a foreign owner, a user posing as a worker and a revoked session on replay', async () => {
  const db = setup(),
    key = randomUUID();
  const { gameId } = await db.change(draft, user, key);
  await expect(
    db.change({ ...cancel(gameId), orderId: null }, { ...user, actorId: randomUUID() }),
  ).rejects.toThrow('FORBIDDEN');
  await expect(db.change(confirm(gameId))).rejects.toThrow('FORBIDDEN');
  await expect(db.change(expire(gameId))).rejects.toThrow('FORBIDDEN');
  db.flags.allowed = false;
  await expect(db.change(draft, user, key)).rejects.toThrow('FORBIDDEN');
});

it('cancels the unpaid draft and releases only its own hold with one receipt', async () => {
  const db = setup(),
    gameId = await db.attach(),
    key = randomUUID();
  db.flags.proof = false;
  const result = await db.change(cancel(gameId), user, key);
  expect(await db.change(cancel(gameId), user, key)).toEqual(result);
  expect(db.data).toMatchObject({
    booking: { state: 'released' },
    game: { state: 'CANCELLED' },
    organizer: 'left',
    issued: [],
    events: ['game.created.v1', 'game.cancelled.v1', 'booking.cancelled'],
  });
  expect(db.log.join(' ')).not.toMatch(/update games.sale_orders|insert into games.sale_refunds/i);
});

it('expires an abandoned attached order only when due, including a conclusively refused attempt', async () => {
  const db = setup(),
    gameId = await db.attach();
  await expect(db.change(expire(gameId), worker)).rejects.toThrow();
  db.data.booking.expiresAt = at;
  db.data.attempts = [observation('declined')];
  expect((await db.change(expire(gameId), worker)).state).toBe('CANCELLED');
  expect(db.data.booking.state).toBe('released');
  expect(db.data.events.at(-1)).toBe('hold.expired');
});

it.each([
  'registration_unknown',
  'registered',
  'authorized',
  'unknown',
  'captured',
  'declined',
  'registering',
])('does not release an unresolved or contradictory %s even after deadline', async (state) => {
  const db = setup(),
    gameId = await db.attach();
  db.data.booking.expiresAt = at;
  db.data.attempts = [{ ...observation(state), finalDeclineEvidence: null }];
  await expect(db.change(expire(gameId), worker)).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
  await expect(db.change(cancel(gameId))).rejects.toThrow('SALE_PAYMENT_UNRESOLVED');
  expect(db.data.booking.state).toBe('held');
  expect(db.data.game?.state).toBe('DRAFT');
});

it('aborts instead of inverting the order lock when L08 attached an order while waiting for the booking', async () => {
  const db = setup(),
    { gameId } = await db.change(draft);
  db.flags.race = true;
  await expect(db.change({ ...cancel(gameId), orderId: null })).rejects.toThrow(
    'SALE_VERSION_CONFLICT',
  );
  expect(db.data.booking.state).toBe('held');
});

it('rolls back the draft on outbox failure and permits a retry without exposing raw SQL errors', async () => {
  const db = setup(),
    key = randomUUID();
  db.flags.outboxFail = true;
  await expect(db.change(draft, user, key)).rejects.toThrow('SALE_SLOT_UNAVAILABLE');
  expect(db.data.game).toBeUndefined();
  db.flags.outboxFail = false;
  expect((await db.change(draft, user, key)).state).toBe('DRAFT');
});

it.each(['deadline', 'quote', 'lost', 'inactive', 'mapping', 'owner'])(
  'refuses a stale or unprotected reservation before persisting a draft: %s',
  async (reason) => {
    const db = setup();
    if (reason === 'deadline') db.data.booking.expiresAt = at;
    if (reason === 'quote') db.data.booking.quoteExpiresAt = at;
    if (reason === 'lost') db.flags.proof = false;
    if (reason === 'inactive') db.data.booking.active = false;
    if (reason === 'mapping') db.flags.covered = false;
    if (reason === 'owner') db.data.booking.payerId = randomUUID();
    await expect(db.change(draft)).rejects.toThrow();
    expect(db.data.game).toBeUndefined();
    expect(db.data.events).toEqual([]);
  },
);

it('allows the payer to leave before an order exists and never reopens a cancelled game', async () => {
  const db = setup();
  const { gameId } = await db.change(draft);
  expect((await db.change({ ...cancel(gameId), orderId: null })).state).toBe('CANCELLED');
  await expect(prepareLocalGamePayment(db.services, user, payment(gameId))).rejects.toThrow();
  expect(db.data.booking.state).toBe('released');
});

it('does not re-release the same orderless court if L06 has already expired it', async () => {
  const db = setup();
  const { gameId } = await db.change(draft);
  db.data.booking.state = 'released';
  db.data.booking.expiresAt = at;
  expect((await db.change({ ...expire(gameId), orderId: null }, worker)).state).toBe('CANCELLED');
  expect(db.data.events).toEqual(['game.created.v1', 'game.cancelled.v1']);
});

it('rolls back a captured-game transition and its invitations if event storage fails', async () => {
  const db = setup(),
    gameId = await db.capture();
  db.flags.outboxFail = true;
  await expect(db.change(confirm(gameId), worker)).rejects.toThrow('SALE_SLOT_UNAVAILABLE');
  expect(db.data.game?.state).toBe('DRAFT');
  expect(db.data.issued).toEqual([]);
  expect(db.data.scheduled).toBe(0);
  expect(db.data.order?.capturedMinor).toBe(800000);
});
