import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  inLocalGameTransaction,
  LocalGameConflict,
  type LocalGameScope,
  type LocalGameTx,
} from '../../../../packages/database/src/local-game-sale.js';

const id = z
  .uuid()
  .refine((value) => /^[1-8]$/.test(value[14] ?? ''))
  .toLowerCase();
const version = z.int().positive().max(2147483647);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
const trustedScope = z.strictObject({
  tenantId: id,
  actorId: id,
  stationId: id,
  courtId: id,
  correlationId: key,
  audience: z.enum(['user', 'worker']),
});
const draft = z.strictObject({
  action: z.literal('draft'),
  holdId: id,
  quoteId: id,
  expectedHoldVersion: version,
  inviteeIds: z
    .array(id)
    .max(3)
    .transform((ids) => ids.sort()),
});
const target = { holdId: id, gameId: id, expectedGameVersion: version };
const sale = { ...target, orderId: id, expectedOrderVersion: version };
const change = z.discriminatedUnion('action', [
  draft,
  z.strictObject({ action: z.literal('confirm'), ...sale }),
  z.strictObject({ action: z.literal('cancel'), ...target, orderId: id.nullable() }),
  z.strictObject({ action: z.literal('expire'), ...target, orderId: id.nullable() }),
]);
const payment = z.strictObject(sale);
const result = z.strictObject({
  gameId: id,
  version,
  state: z.enum(['DRAFT', 'SCHEDULED', 'CANCELLED']),
});
type Action = z.infer<typeof change>['action'] | 'prepare';
type Locked = NonNullable<Awaited<ReturnType<LocalGameTx['lock']>>>;
type Booking = Locked['booking'];

// L17 binds these ports to the current L07 session or a station-scoped worker
// and L06's current exclusion/turnover evidence. Neither port accepts client grants.
export interface LocalGameServices {
  pool: Pool;
  authorized(scope: LocalGameScope, action: Action): boolean;
  covered(
    scope: LocalGameScope,
    interval: Readonly<
      Pick<
        Booking,
        'intervalId' | 'poolVersion' | 'mappingVersion' | 'startsAt' | 'endsAt' | 'blockedUntil'
      >
    >,
  ): boolean;
}
type Code =
  | 'INVALID_COMMAND'
  | 'FORBIDDEN'
  | 'SALE_VERSION_CONFLICT'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'SALE_HOLD_EXPIRED'
  | 'SALE_PAYMENT_UNRESOLVED'
  | 'SALE_PROTECTION_UNVERIFIED'
  | 'SALE_SLOT_UNAVAILABLE';
export class LocalGameError extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}
function check(condition: unknown, code: Code = 'SALE_VERSION_CONFLICT'): asserts condition {
  if (!condition) throw new LocalGameError(code);
}
function decode<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  check(parsed.success, 'INVALID_COMMAND');
  return parsed.data;
}
function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
function verify(services: LocalGameServices, scope: LocalGameScope, action: Action) {
  check(
    scope.audience === (action === 'confirm' || action === 'expire' ? 'worker' : 'user') &&
      services.authorized(scope, action) === true,
    'FORBIDDEN',
  );
}

async function transaction<T>(
  services: LocalGameServices,
  actor: LocalGameScope,
  action: Action,
  execute: (tx: LocalGameTx, scope: LocalGameScope) => Promise<T>,
) {
  const scope = Object.freeze(decode(trustedScope, actor));
  try {
    verify(services, scope, action);
    return await inLocalGameTransaction(services.pool, scope, async (tx) => {
      const output = await execute(tx, scope);
      verify(services, scope, action);
      return output;
    });
  } catch (error) {
    if (error instanceof LocalGameError) throw error;
    if (error instanceof LocalGameConflict) throw new LocalGameError('SALE_VERSION_CONFLICT');
    // Do not leak DB details, implementation exceptions, or caller-supplied values.
    throw new LocalGameError('SALE_SLOT_UNAVAILABLE');
  }
}

async function lock(tx: LocalGameTx, scope: LocalGameScope, holdId: string) {
  const locked = await tx.lock(holdId);
  check(
    locked && (scope.audience === 'worker' || locked.booking.payerId === scope.actorId),
    'FORBIDDEN',
  );
  const { order, booking, game } = locked;
  if (order)
    check(
      order.bookingId === booking.id &&
        order.gameId === game?.id &&
        order.payerId === booking.payerId &&
        order.quoteId === booking.quoteId &&
        order.amountMinor === booking.amountMinor,
      'FORBIDDEN',
    );
  return locked;
}
function ownDraft(
  locked: Locked,
  input: { gameId: string; expectedGameVersion: number; orderId: string | null },
) {
  const { game, order } = locked;
  check(
    game?.correct === true && game.id === input.gameId && (order?.id ?? null) === input.orderId,
    'FORBIDDEN',
  );
  check(game.state === 'DRAFT' && game.version === input.expectedGameVersion);
  return game;
}

// L08 is the sole writer of the financial ledger. A terminal refusal is usable
// only with the independently attested observation which closed that attempt.
function checkFunds({ order, attempts }: Locked, mode: 'unpaid' | 'captured') {
  if (!order) {
    check(mode === 'unpaid' && !attempts.length, 'SALE_PAYMENT_UNRESOLVED');
    return;
  }
  check(
    order.reservedMinor === 0 &&
      order.refundedMinor === 0 &&
      order.capturedMinor === (mode === 'captured' ? order.amountMinor : 0),
    'SALE_PAYMENT_UNRESOLVED',
  );
  let captured = 0;
  for (const attempt of attempts) {
    check(
      attempt.amountMinor === order.amountMinor &&
        attempt.merchantReference === attempt.id &&
        attempt.observedId === attempt.id &&
        attempt.observedState === attempt.state &&
        attempt.review === false,
      'SALE_PAYMENT_UNRESOLVED',
    );
    if (attempt.state === 'captured' && attempt.finalDeclineEvidence === null) captured++;
    else
      check(
        attempt.state === 'declined' && id.safeParse(attempt.finalDeclineEvidence).success,
        'SALE_PAYMENT_UNRESOLVED',
      );
  }
  check(captured === (mode === 'captured' ? 1 : 0), 'SALE_PAYMENT_UNRESOLVED');
}

async function protectedSlot(
  tx: LocalGameTx,
  services: LocalGameServices,
  scope: LocalGameScope,
  b: Booking,
  paid: boolean,
) {
  const { now, valid } = await tx.proof(b);
  if (!paid)
    check(
      b.state === 'held' && b.expiresAt > now && b.quoteExpiresAt > now && b.published === true,
      'SALE_HOLD_EXPIRED',
    );
  else check(b.state === 'confirmed', 'SALE_PAYMENT_UNRESOLVED');
  const { intervalId, poolVersion, mappingVersion, startsAt, endsAt, blockedUntil } = b;
  check(
    valid === true &&
      b.active === true &&
      startsAt > now &&
      endsAt > startsAt &&
      blockedUntil >= endsAt &&
      services.covered(scope, {
        intervalId,
        poolVersion,
        mappingVersion,
        startsAt,
        endsAt,
        blockedUntil,
      }) === true,
    'SALE_PROTECTION_UNVERIFIED',
  );
  return now;
}

/** Read-only handoff to L08, not a payment authorization. L08 repeats admission
 * under its own claim lock and binds the idempotency key before any dispatch. */
export async function prepareLocalGamePayment(
  services: LocalGameServices,
  actor: LocalGameScope,
  raw: unknown,
) {
  const input = decode(payment, raw);
  return transaction(services, actor, 'prepare', async (tx, scope) => {
    const data = await lock(tx, scope, input.holdId);
    ownDraft(data, input);
    check(data.order && data.order.version === input.expectedOrderVersion);
    checkFunds(data, 'unpaid');
    await protectedSlot(tx, services, scope, data.booking, false);
    return { orderId: data.order.id, expectedVersion: data.order.version };
  });
}

export async function changeLocalGame(
  services: LocalGameServices,
  actor: LocalGameScope,
  requestKey: string,
  raw: unknown,
) {
  const input = decode(change, raw);
  const keyDigest = digest(decode(key, requestKey));
  return transaction(services, actor, input.action, async (tx, scope) => {
    const cmd = {
      operation: 'localGame.' + input.action,
      keyDigest,
      payloadDigest: digest(
        JSON.stringify([scope.stationId, scope.courtId, scope.audience, input]),
      ),
    };
    const previous = await tx.receipt(cmd);
    if (previous) {
      check(previous.digest === cmd.payloadDigest, 'IDEMPOTENCY_KEY_REUSED');
      return decode(result, previous.result);
    }
    const data = await lock(tx, scope, input.holdId);
    const { booking, order } = data;
    verify(services, scope, input.action);
    if (input.action === 'draft') {
      check(
        booking.quoteId === input.quoteId &&
          booking.version === input.expectedHoldVersion &&
          !order &&
          !data.game,
      );
      check(
        !input.inviteeIds.includes(scope.actorId) &&
          new Set(input.inviteeIds).size === input.inviteeIds.length,
        'INVALID_COMMAND',
      );
      const gameId = randomUUID();
      const friends = await tx.friends(scope.actorId, gameId, input.inviteeIds);
      check(friends.length === input.inviteeIds.length, 'FORBIDDEN');
      const now = await protectedSlot(tx, services, scope, booking, false);
      await tx.draft(gameId, booking, friends);
      const output = decode(result, { gameId, version: 1, state: 'DRAFT' });
      await tx.record(cmd, output, booking, now);
      return output;
    }
    const game = ownDraft(data, input);
    const output = decode(result, {
      gameId: game.id,
      version: game.version + 1,
      state: input.action === 'confirm' ? 'SCHEDULED' : 'CANCELLED',
    });
    if (input.action === 'confirm') {
      check(order && order.version === input.expectedOrderVersion);
      checkFunds(data, 'captured');
      // Blocked or no longer active friends never receive an invitation.
      const friends = await tx.friends(booking.payerId, game.id);
      const now = await protectedSlot(tx, services, scope, booking, true);
      await tx.schedule(game, booking, friends);
      await tx.record(cmd, output, booking, now);
    } else {
      checkFunds(data, 'unpaid');
      check(
        booking.state === 'held' || (!order && booking.state === 'released'),
        'SALE_PAYMENT_UNRESOLVED',
      );
      const { now } = await tx.proof(booking);
      const expire = input.action === 'expire';
      if (expire) check(booking.expiresAt <= now, 'SALE_VERSION_CONFLICT');
      await tx.cancel(game, booking, expire);
      await tx.record(cmd, output, booking, now);
    }
    return output;
  });
}
